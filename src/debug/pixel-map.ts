// 화소 격자 그리기·읽기(훅 버전 2). hook.ts만 쓰는 내부 모듈이다.
// MCP 서버의 헤드리스 대상(Node)과 실시간 대상(브라우저 탭)이 같은 코드를 쓰므로 화면 API 없이 셀 버퍼만 다룬다.
// 셀 지정 해석은 hook.ts의 resolveCel을 인자로 받는다. getPixel·celHash와 같은 규칙을 한 곳에서만 정하기 위해서다.
import { colorApi } from '../core/color';
import { compositeApi } from '../core/composite';
import type { Cel, EditorState, EditorStore, HexColor, Layer, LayerId, PixelBuffer, RGBA, Rect } from '../core/types';
import { PIXEL_MAP_CHARS, PIXEL_MAP_MAX, PIXEL_MAP_TRANSPARENT, STRICT_HEX_PATTERN } from './types';
import type { CelRef, PixelMapDrawInput, PixelMapDrawResult, PixelMapReadOptions, PixelMapReadResult } from './types';

export interface ResolvedCel {
  readonly layer: Layer;
  readonly frameIndex: number;
  readonly cel: Cel;
}

/** 셀 지정 해석. 잘못된 지정이면 이유 문구 */
export type CelResolver = (state: EditorState, at: CelRef | undefined) => ResolvedCel | string;

const STRICT_HEX = new RegExp(STRICT_HEX_PATTERN);
const COLOR_FORMAT_HINT = "'#rrggbb' 또는 '#rrggbbaa'(예: '#08f8f8', 투명 '#00000000')";
const TRANSPARENT_HEX: HexColor = '#00000000';

function isIndex(v: unknown, length: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < length;
}

/** resolveCel의 이유 문구에 있는 레이어·프레임 범위를 덧붙인다. Claude가 다음 호출에서 고를 값을 바로 알게 하려고 */
export function celErrorText(state: EditorState, reason: string): string {
  const layers = state.doc.layers.length;
  const frames = state.doc.frames.length;
  return `셀 지정이 잘못되었습니다: ${reason} 레이어는 아래(0)부터 센 인덱스 0~${layers - 1} 또는 레이어 id, 프레임은 0~${frames - 1}입니다.`;
}

function describeValue(v: unknown): string {
  return typeof v === 'string' ? `'${v}'` : String(v);
}

/** RGBA 네 값을 32비트 키로 묶는다. 화소마다 문자열을 만들지 않기 위해서다 */
function keyAt(d: Uint8ClampedArray, p: number): number {
  return ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
}

function keyOf(c: RGBA): number {
  return ((c.r << 24) | (c.g << 16) | (c.b << 8) | c.a) >>> 0;
}

function colorOfKey(key: number): RGBA {
  return { r: (key >>> 24) & 255, g: (key >>> 16) & 255, b: (key >>> 8) & 255, a: key & 255 };
}

// ─────────────────────────────────────────────────────────────
// 그리기
// ─────────────────────────────────────────────────────────────

interface DrawPlan {
  readonly rows: readonly string[];
  /** null은 건드리지 않는 칸 */
  readonly colors: ReadonlyMap<string, RGBA | null>;
  readonly x: number;
  readonly y: number;
  readonly layerId: LayerId;
  readonly frameIndex: number;
}

/** 입력을 모두 검사해 칠할 계획을 만든다. 하나라도 틀리면 고칠 방법을 넣은 문구. 상태는 읽기만 한다 */
function planDraw(state: EditorState, resolve: CelResolver, input: PixelMapDrawInput, at: CelRef | undefined): DrawPlan | string {
  if (typeof input !== 'object' || input === null) return '입력은 {rows, legend, x?, y?} 객체여야 합니다.';

  // 1) 행
  const rowsValue: unknown = input.rows;
  if (!Array.isArray(rowsValue) || rowsValue.length === 0) {
    return "rows는 1행 이상의 문자열 배열이어야 합니다(예: ['K.K', '.K.']).";
  }
  const list: readonly unknown[] = rowsValue;
  const rows: string[] = [];
  for (let r = 0; r < list.length; r++) {
    const row = list[r];
    if (typeof row !== 'string') return `rows[${r}]가 문자열이 아닙니다(${describeValue(row)}). 행은 모두 문자열이어야 합니다.`;
    rows.push(row);
  }
  const w = rows[0].length;
  if (w === 0) return 'rows[0]이 빈 문자열입니다. 행은 1자 이상이어야 합니다.';
  for (let r = 1; r < rows.length; r++) {
    if (rows[r].length !== w) {
      return `rows[0]은 ${w}자인데 rows[${r}]은 ${rows[r].length}자입니다. 모든 행의 길이를 같게 맞추세요(칠하지 않을 칸은 범례 값이 null인 문자로 채웁니다).`;
    }
  }
  const h = rows.length;

  // 2) 놓을 위치
  const x = input.x ?? 0;
  const y = input.y ?? 0;
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    return `x·y는 정수여야 합니다(x ${describeValue(x)}, y ${describeValue(y)}).`;
  }

  // 3) 범례 키, 4) 범례 값
  const legendValue: unknown = input.legend;
  if (typeof legendValue !== 'object' || legendValue === null || Array.isArray(legendValue)) {
    return `legend는 문자 하나 → 색(또는 null) 객체여야 합니다(예: {"K": "#080808", ".": null}). 색은 ${COLOR_FORMAT_HINT}입니다.`;
  }
  const entries: readonly [string, unknown][] = Object.entries(legendValue);
  for (const [key] of entries) {
    if (key.length !== 1) return `범례 키 '${key}'는 ${key.length}자입니다. 범례 키는 문자 하나여야 합니다.`;
  }
  const colors = new Map<string, RGBA | null>();
  for (const [key, value] of entries) {
    if (value === null) {
      colors.set(key, null);
      continue;
    }
    const rgba = typeof value === 'string' && STRICT_HEX.test(value) ? colorApi.parseHex(value) : null;
    if (rgba === null) {
      return `범례 '${key}'의 값 ${describeValue(value)}은 색 형식이 아닙니다. ${COLOR_FORMAT_HINT}로 쓰고, 건드리지 않을 칸이면 null로 두세요.`;
    }
    colors.set(key, rgba);
  }

  // 5) 격자의 모든 문자가 범례에 있다
  for (let r = 0; r < h; r++) {
    const row = rows[r];
    for (let c = 0; c < w; c++) {
      const ch = row[c];
      if (!colors.has(ch)) {
        return `격자의 문자 '${ch}'가 범례에 없습니다(처음 위치: rows[${r}]의 ${c}번째 문자(0부터)). 범례에 '${ch}'의 색을 넣거나, 칠하지 않을 칸이면 '${ch}': null을 넣으세요.`;
      }
    }
  }

  // 6) 셀 지정
  const target = resolve(state, at);
  if (typeof target === 'string') return celErrorText(state, target);

  // 7) 격자 상자가 문서 안
  const W = state.doc.width;
  const H = state.doc.height;
  if (w > W || h > H) {
    return `격자(${w}×${h})가 문서 ${W}×${H}보다 큽니다. 격자를 ${W}×${H} 이하로 나눠 여러 번 칠하세요.`;
  }
  if (x < 0 || y < 0 || x + w > W || y + h > H) {
    return `격자(${w}×${h})를 (${x}, ${y})에 놓으면 문서 ${W}×${H} 밖으로 나갑니다. 이 격자는 x 0~${W - w}, y 0~${H - h}에 놓을 수 있습니다.`;
  }

  // 8) 숨긴 레이어: 화면 도구와 같은 규칙으로 칠하지 않는다
  if (!target.layer.visible) {
    const index = state.doc.layers.indexOf(target.layer);
    return `레이어 '${target.layer.name}'(인덱스 ${index})가 숨겨져 있어 칠하지 않았습니다. 레이어를 보이게 한 뒤 다시 칠하세요.`;
  }

  return { rows, colors, x, y, layerId: target.layer.id, frameIndex: target.frameIndex };
}

/** 트랜잭션 하나로 칠하고 실제로 바뀐 화소 수를 돌려준다. 바뀐 화소가 없으면 commit이 기록을 남기지 않는다 */
function paint(store: EditorStore, plan: DrawPlan): number {
  const frameId = store.getState().doc.frames[plan.frameIndex].id;
  const tx = store.history.beginTransaction('화소 격자 그리기');
  let changed = 0;
  try {
    const buf = tx.cel(plan.layerId, frameId);
    const d = buf.data;
    for (let j = 0; j < plan.rows.length; j++) {
      const row = plan.rows[j];
      for (let i = 0; i < row.length; i++) {
        const c = plan.colors.get(row[i]);
        if (c === undefined || c === null) continue;
        const p = ((plan.y + j) * buf.width + plan.x + i) * 4;
        if (d[p] === c.r && d[p + 1] === c.g && d[p + 2] === c.b && d[p + 3] === c.a) continue;
        d[p] = c.r;
        d[p + 1] = c.g;
        d[p + 2] = c.b;
        d[p + 3] = c.a;
        changed++;
      }
    }
    tx.commit();
  } catch (err) {
    // 반쯤 칠한 셀을 남기지 않는다(actions.ts의 선택 영역 지우기와 같은 처리)
    tx.cancel();
    throw err;
  }
  return changed;
}

export function drawPixelMap(
  store: EditorStore,
  resolve: CelResolver,
  input: PixelMapDrawInput,
  at: CelRef | undefined,
): PixelMapDrawResult {
  const plan = planDraw(store.getState(), resolve, input, at);
  if (typeof plan === 'string') return { ok: false, message: plan, changed: 0 };
  return { ok: true, changed: paint(store, plan) };
}

// ─────────────────────────────────────────────────────────────
// 읽기
// ─────────────────────────────────────────────────────────────

function intOrThrow(name: string, v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new Error(`${name}는 정수여야 합니다: ${describeValue(v)}`);
  return v;
}

/** 문서와 교차한 요청 사각형 */
function requestRect(state: EditorState, o: PixelMapReadOptions): Rect {
  const W = state.doc.width;
  const H = state.doc.height;
  const x = intOrThrow('x', o.x ?? 0);
  const y = intOrThrow('y', o.y ?? 0);
  const wIn = o.width ?? null;
  const hIn = o.height ?? null;
  if (wIn !== null && intOrThrow('width', wIn) < 1) throw new Error(`width는 1 이상이어야 합니다: ${wIn}`);
  if (hIn !== null && intOrThrow('height', hIn) < 1) throw new Error(`height는 1 이상이어야 합니다: ${hIn}`);
  const w = wIn ?? W - x;
  const h = hIn ?? H - y;
  const x0 = Math.max(x, 0);
  const y0 = Math.max(y, 0);
  const x1 = Math.min(x + w, W);
  const y1 = Math.min(y + h, H);
  if (x1 <= x0 || y1 <= y0) {
    const req = `x ${x}, y ${y}, width ${wIn ?? '문서 끝까지'}, height ${hIn ?? '문서 끝까지'}`;
    throw new Error(`읽을 영역(${req})이 문서 ${W}×${H}와 겹치지 않습니다. x는 0~${W - 1}, y는 0~${H - 1} 범위에서 고르세요.`);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function readSource(state: EditorState, resolve: CelResolver, o: PixelMapReadOptions): PixelBuffer {
  const source = o.source ?? 'cel';
  if (source === 'composite') {
    const frames = state.doc.frames.length;
    const f = o.frame ?? state.activeFrame;
    if (!isIndex(f, frames)) throw new Error(`프레임 인덱스 ${describeValue(f)}는 0~${frames - 1} 범위를 벗어납니다.`);
    return compositeApi.compositeFrame(state.doc, f);
  }
  if (source === 'cel') {
    const r = resolve(state, { layer: o.layer, frame: o.frame });
    if (typeof r === 'string') throw new Error(celErrorText(state, r));
    return r.cel;
  }
  throw new Error(`source는 'cel' 또는 'composite'여야 합니다: ${describeValue(source)}`);
}

function countDistinct(buf: PixelBuffer, rect: Rect): number {
  const seen = new Set<number>();
  const d = buf.data;
  for (let j = 0; j < rect.h; j++) {
    for (let i = 0; i < rect.w; i++) {
      const p = ((rect.y + j) * buf.width + rect.x + i) * 4;
      if (d[p + 3] !== 0) seen.add(keyAt(d, p));
    }
  }
  return seen.size;
}

export function readPixelMap(state: EditorState, resolve: CelResolver, opts: PixelMapReadOptions | undefined): PixelMapReadResult {
  const o: PixelMapReadOptions = opts ?? {};
  if (typeof o !== 'object' || o === null) throw new Error('읽기 옵션은 객체여야 합니다.');
  const inter = requestRect(state, o);
  const rect: Rect = { x: inter.x, y: inter.y, w: Math.min(inter.w, PIXEL_MAP_MAX), h: Math.min(inter.h, PIXEL_MAP_MAX) };
  const truncatedFrom = inter.w > PIXEL_MAP_MAX || inter.h > PIXEL_MAP_MAX ? inter : null;
  const buf = readSource(state, resolve, o);

  // 팔레트 i번 색은 언제나 i번째 문자다. 같은 색이 여러 번 있으면 앞 인덱스를 쓴다
  const palette = state.doc.palette;
  const reserved = Math.min(palette.length, PIXEL_MAP_CHARS.length);
  const paletteChars = new Map<number, string>();
  for (let i = 0; i < reserved; i++) {
    const key = keyOf(palette[i]);
    if (!paletteChars.has(key)) paletteChars.set(key, PIXEL_MAP_CHARS[i]);
  }
  // 팔레트 밖 색은 격자에서 처음 나온 순서(행 우선)로 reserved번째 문자부터 받는다
  const extraChars = new Map<number, string>();
  let next = reserved;

  const legend: Record<string, HexColor> = {};
  const rows: string[] = [];
  const d = buf.data;
  for (let j = 0; j < rect.h; j++) {
    let line = '';
    for (let i = 0; i < rect.w; i++) {
      const p = ((rect.y + j) * buf.width + rect.x + i) * 4;
      if (d[p + 3] === 0) {
        line += PIXEL_MAP_TRANSPARENT;
        legend[PIXEL_MAP_TRANSPARENT] = TRANSPARENT_HEX;
        continue;
      }
      const key = keyAt(d, p);
      let ch = paletteChars.get(key) ?? extraChars.get(key);
      if (ch === undefined) {
        if (next >= PIXEL_MAP_CHARS.length) {
          const n = countDistinct(buf, rect);
          throw new Error(
            `읽을 영역(x ${rect.x}, y ${rect.y}, ${rect.w}×${rect.h})의 서로 다른 색이 ${n}개라 문자 ${PIXEL_MAP_CHARS.length}개로 나타낼 수 없습니다` +
              `(팔레트 앞 ${reserved}색이 문자 ${reserved}개를 미리 차지합니다). width·height를 줄여 더 작은 영역으로 나눠 읽으세요.`,
          );
        }
        ch = PIXEL_MAP_CHARS[next];
        next++;
        extraChars.set(key, ch);
      }
      if (!Object.hasOwn(legend, ch)) legend[ch] = colorApi.toHex(colorOfKey(key));
      line += ch;
    }
    rows.push(line);
  }
  return { rect, rows, legend, truncatedFrom };
}
