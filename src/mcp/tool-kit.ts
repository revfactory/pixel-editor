// MCP 도구 공통 도우미(계약 src/mcp/types.ts의 McpToolKit).
// 도구 묶음(tools-*.ts)이 입력 스키마 조각, 결과 형식, 범위 오류 문구를 같은 모양으로 쓰게 한다.
// Claude는 도구 설명과 오류 문구만 보고 다음 호출을 고치므로, 문구에 허용 범위와 있는 값을 넣는다.
// 이 파일은 MCP 서버가 불러오므로 표준 출력에 쓰는 로그 함수를 부르지 않는다(stdout은 MCP 프로토콜 전용).
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { colorApi } from '../core/color';
import type { ActionResult, Point, RGBA } from '../core/types';
import { STRICT_HEX_PATTERN } from '../debug/types';
import type { DebugSummary } from '../debug/types';
import type { EditorTarget, McpResultBody, McpSchemaKit, McpToolKit, TargetAcquired } from './types';

/** 색 형식 오류 문구. 스키마 검사와 hexToRgba가 같은 문구를 써야 Claude가 어느 경로에서든 같은 안내를 받는다 */
const COLOR_FORMAT_MESSAGE = "색은 '#rrggbb' 또는 '#rrggbbaa' 형식이다(예: '#08f8f8', 투명 '#00000000')";

const strictHex = new RegExp(STRICT_HEX_PATTERN);

// 숫자 끝자리 읽는 소리에 받침이 없으면(2 이, 4 사, 5 오, 9 구) '가', 있으면 '이'를 붙인다
const NO_FINAL_CONSONANT_DIGITS = new Set(['2', '4', '5', '9']);
function subjectParticle(n: number): '이' | '가' {
  const s = String(n);
  return NO_FINAL_CONSONANT_DIGITS.has(s.charAt(s.length - 1)) ? '가' : '이';
}

const schemas: McpSchemaKit = {
  color: (description) => z.string().regex(strictHex, { error: COLOR_FORMAT_MESSAGE }).describe(description),
  // .int()만 두면 JSON 스키마 범위가 ±2^53이 되므로 min·max를 함께 둔다(sdk-notes)
  layer: () => z.number().int().min(0).max(255).optional().describe('레이어 번호. 0이 맨 아래, 생략하면 활성 레이어'),
  frame: () => z.number().int().min(0).max(9999).optional().describe('프레임 번호(0부터). 생략하면 활성 프레임'),
  path: (description) => z.string().min(1).max(512).describe(description),
  overwrite: () => z.boolean().optional().describe('같은 이름 파일이 있으면 true일 때만 덮어쓴다(기본 false)'),
};

function resultBody(acquired: TargetAcquired | null, body: McpResultBody | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { ok: true };
  if (acquired !== null) out.target = acquired.target.kind;
  Object.assign(out, body);
  // 대상이 바뀐 사실은 바뀐 뒤 첫 호출에만 온다. 놓치면 Claude가 다른 문서를 고치는 줄 모른다
  if (acquired !== null && acquired.switched) out.targetSwitched = acquired.switched;
  return out;
}

function ok(acquired: TargetAcquired | null, body?: McpResultBody): CallToolResult {
  const structured = resultBody(acquired, body);
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured };
}

function fail(message: string, acquired?: TargetAcquired | null): CallToolResult {
  const switched = acquired?.switched ?? null;
  if (switched === null) {
    return { isError: true, content: [{ type: 'text', text: message }], structuredContent: { ok: false, error: message } };
  }
  // router는 acquire에서 바뀐 사실을 한 번만 알려 준다. 실패 결과에서 빠지면 Claude는 다음 호출부터 다른 문서를 고치는 줄 모른다(B42)
  const text = `대상이 바뀌었다: ${switched}\n이번 호출은 실패했다: ${message}`;
  return {
    isError: true,
    content: [{ type: 'text', text }],
    structuredContent: { ok: false, error: text, targetSwitched: switched },
  };
}

function image(acquired: TargetAcquired, pngBase64: string, body?: McpResultBody): CallToolResult {
  const structured = resultBody(acquired, body);
  return {
    content: [
      { type: 'image', data: pngBase64, mimeType: 'image/png' },
      { type: 'text', text: JSON.stringify(structured) },
    ],
    structuredContent: structured,
  };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function guard<A>(handler: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    try {
      // await를 try 안에 두어 동기 예외와 거부된 Promise를 모두 잡는다
      return await handler(args);
    } catch (e) {
      return fail(errorText(e));
    }
  };
}

async function afterAcquire(acquired: TargetAcquired, run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    // guard까지 올라간 예외는 acquired를 모르므로, acquire 뒤 예외는 여기서 잡아 대상 변경 알림을 함께 싣는다
    return await run();
  } catch (e) {
    return fail(errorText(e), acquired);
  }
}

async function changeInfo(target: EditorTarget, before: DebugSummary): Promise<McpResultBody> {
  const after = await target.summary();
  return {
    changed: after.revision !== before.revision,
    revision: after.revision,
    undoDepth: after.undoDepth,
    redoDepth: after.redoDepth,
    dirty: after.dirty,
    // 상태 표시줄에 남은 앞 호출·사람의 알림을 이번 결과로 싣지 않는다. 같은 문구가 다시 뜰 수 있어 문구 대신 번호를 비교한다(D61)
    notice: after.noticeSeq !== before.noticeSeq ? after.notice : null,
  };
}

function hexToRgba(hex: string): RGBA {
  // colorApi.parseHex는 '#fff'와 앞뒤 공백도 받으므로, 도구 입력은 엄격한 형식으로 먼저 거른다
  if (typeof hex !== 'string' || !strictHex.test(hex)) throw new Error(COLOR_FORMAT_MESSAGE);
  const c = colorApi.parseHex(hex);
  if (c === null) throw new Error(COLOR_FORMAT_MESSAGE);
  return c;
}

function inIndexRange(n: number, count: number): boolean {
  return Number.isInteger(n) && n >= 0 && n < count;
}

function layerError(summary: DebugSummary, layer: number | undefined): string | null {
  if (layer === undefined || inIndexRange(layer, summary.layers.length)) return null;
  const list = summary.layers.map((l, i) => `${i} '${l.name}'(${l.id})`).join(', ');
  return `레이어 ${layer}${subjectParticle(layer)} 없다. 있는 레이어(0이 맨 아래): ${list}`;
}

function frameError(summary: DebugSummary, frame: number | undefined): string | null {
  const count = summary.frames.length;
  if (frame === undefined || inIndexRange(frame, count)) return null;
  return `프레임 ${frame}${subjectParticle(frame)} 없다. 프레임은 0~${count - 1}이다(모두 ${count}개)`;
}

function pointError(summary: DebugSummary, p: Point, what = '좌표'): string | null {
  const { width: w, height: h } = summary;
  if (p.x >= 0 && p.x < w && p.y >= 0 && p.y < h) return null;
  return (
    `${what} (${p.x}, ${p.y})${subjectParticle(p.y)} 문서 밖이다. ` +
    `x는 0~${w - 1}, y는 0~${h - 1}이어야 한다(문서 ${w}×${h})`
  );
}

function expectOk(r: ActionResult, what: string): void {
  if (!r.ok) throw new Error(`${what}: ${r.message ?? '실패했다(이유 없음)'}`);
}

export const toolKit: McpToolKit = {
  schemas,
  ok,
  fail,
  image,
  guard,
  afterAcquire,
  changeInfo,
  hexToRgba,
  layerError,
  frameError,
  pointError,
  expectOk,
};
