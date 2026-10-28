// QA 확인용(debug-hook 1회차): src/debug/hook.ts 사본에 변이를 넣고 src/debug/hook.test.ts 사본이 잡는지 본다.
// src는 고치지 않는다. 사본은 _workspace/tmp/qa-debug-hook-mut/m<N>/에 만들고 별도 vitest 설정으로 실행한다.
// 실행: node _workspace/qa-probes/debug-hook-mut-run.mjs
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT = join(ROOT, '_workspace/tmp/qa-debug-hook-mut');
const SRC = (f) => readFileSync(join(ROOT, 'src/debug', f), 'utf8');
const UP = '../../../../src/';

const rewrite = (code) =>
  code
    .replaceAll("'../core/", `'${UP}core/`)
    .replaceAll("'../io/", `'${UP}io/`)
    .replaceAll("'../render/", `'${UP}render/`)
    .replaceAll("'../tools/", `'${UP}tools/`)
    .replaceAll("'../ui/", `'${UP}ui/`)
    .replaceAll("from './types'", `from '${UP}debug/types'`);

/** [이름, 찾을 문자열, 바꿀 문자열] — 모두 hook.ts 대상 */
const MUTATIONS = [
  ['기준(변이 없음, 놓침이어야 정상)', 'const PALETTE_FORMATS', 'const PALETTE_FORMATS'],
  ['마지막 점 move 생략', 'for (let i = 1; i < points.length; i++)', 'for (let i = 1; i < points.length - 1; i++)'],
  ['첫 점에도 move', 'for (let i = 1; i < points.length; i++)', 'for (let i = 0; i < points.length; i++)'],
  ['레이어 인덱스를 위부터', 'layer = doc.layers[layerRef];', 'layer = doc.layers[doc.layers.length - 1 - layerRef];'],
  ['프레임 생략 시 0', 'const frameIndex = at?.frame ?? state.activeFrame;', 'const frameIndex = at?.frame ?? 0;'],
  ['차단 목록 무시', 'if (!DEBUG_RUN_BLOCKED_TYPES.some((t) => t === type)) return null;', 'return null;'],
  ['colorCounts가 알파 0도 셈', 'if (d[i + 3] === 0) continue;', ''],
  ['alphaStats 254를 불투명으로', 'else if (a === 255) out.opaque++;', 'else if (a >= 254) out.opaque++;'],
  ['alphaStats 1을 투명으로', 'if (a === 0) out.transparent++;', 'if (a <= 1) out.transparent++;'],
  ['preview.frame을 activeFrame으로', 'frame: deps.previewFrame(),', 'frame: s.activeFrame,'],
  ['hover 항상 null', 'hover: s.hover === null ? null : { x: s.hover.x, y: s.hover.y },', 'hover: null,'],
  ['pixelToClient가 left·top 무시', 'return viewportApi.pixelToClient(x, y, layout, m);', 'return viewportApi.pixelToClient(x, y, layout, { ...m, left: 0, top: 0 });'],
  ['colorCounts all이 첫 프레임만', 'for (const frame of doc.frames)', 'for (const frame of doc.frames.slice(0, 1))'],
  ['colorCounts all이 첫 레이어만', 'for (const layer of doc.layers)', 'for (const layer of doc.layers.slice(0, 1))'],
  ['loadProject 실패를 ok true로', 'if (!parsed.ok) return fail(parsed.error);', 'if (!parsed.ok) return { ok: true };'],
  ['loadPalette 오류 무시', 'if (parsed.error !== undefined) return fail(parsed.error);', ''],
  ['loadPalette 색 0개 허용', "if (parsed.colors.length === 0) return fail('팔레트 파일에 색이 없습니다.');", ''],
  ['saveProject가 markSaved', 'return projectApi.serialize(state().doc);', 'const t = projectApi.serialize(state().doc); deps.store.markSaved(); return t;'],
  ['stroke가 tool.select 디스패치', 'const ctx = deps.toolContext;', "deps.dispatch({ type: 'tool.select', tool: toolId }); const ctx = deps.toolContext;"],
  ['exportSheet 기본 간격 1', 'padding: opts?.padding ?? SHEET_DEFAULTS.padding,', 'padding: opts?.padding ?? 1,'],
  ['exportPng 기본 프레임 0', 'frameIndex: frameOrThrow(opts?.frame)', 'frameIndex: frameOrThrow(opts?.frame ?? 0)'],
  ['alphaStats composite가 활성 셀', 'countAlpha(compositeApi.compositeFrame(s.doc, frameOrThrow(undefined)), out);', 'countAlpha(celOrThrow(undefined).cel, out);'],
  ['button 무시', 'const button = opts?.button ?? 0;', 'const button = 0;'],
  ['shift 무시', 'const shift = opts?.shift ?? false;', 'const shift = false;'],
  ['팔레트 대문자', 'palette: doc.palette.map((c) => colorApi.toHex(c)),', 'palette: doc.palette.map((c) => colorApi.toHex(c).toUpperCase()),'],
  ['celCopy가 형식 배열', 'data: Array.from(cel.data)', 'data: cel.data as unknown as number[]'],
  ['도구 예외 시 cancel 생략', '        t.cancel(ctx);', ''],
  ['getCompositePixel 프레임 생략 시 0', 'const f = frame ?? s.activeFrame;', 'const f = frame ?? 0;'],
  ['dispatch 예외를 다시 던짐', '      return fail(errorText(err));\n    }\n  }\n\n  function stroke', '      throw err;\n    }\n  }\n\n  function stroke'],
  ['activeLayerIndex를 위부터', 'activeLayerIndex: documentApi.layerIndex(doc, s.activeLayerId),', 'activeLayerIndex: doc.layers.length - 1 - documentApi.layerIndex(doc, s.activeLayerId),'],
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, 'vitest.config.mjs'),
  `export default { test: { root: ${JSON.stringify(ROOT)}, environment: 'node', include: ['_workspace/tmp/qa-debug-hook-mut/**/*.test.ts'] } };\n`,
);

const results = [];
MUTATIONS.forEach(([name, from, to], i) => {
  const dir = join(OUT, `m${i + 1}`);
  mkdirSync(dir, { recursive: true });
  let code = rewrite(SRC('hook.ts'));
  if (!code.includes(from)) throw new Error(`변이 ${i + 1} '${name}': 찾을 문자열이 없음`);
  code = code.replace(from, to);
  writeFileSync(join(dir, 'hook.ts'), code);
  writeFileSync(join(dir, 'hook.test.ts'), rewrite(SRC('hook.test.ts')));
  let caught = false;
  let detail = '';
  try {
    execSync(`npx vitest run --config ${join(OUT, 'vitest.config.mjs')} ${join(dir, 'hook.test.ts')}`, { cwd: ROOT, stdio: 'pipe' });
  } catch (e) {
    caught = true;
    const out = String(e.stdout ?? '');
    detail = (out.match(/Tests\s+.*$/m) ?? [''])[0];
  }
  results.push({ n: i + 1, name, caught, detail });
});
for (const r of results) console.log(`m${r.n}\t${r.caught ? '잡음' : '놓침'}\t${r.name}\t${r.detail}`);
