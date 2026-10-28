// QA 확인용(tools-paint 1회차): 소유 파일 사본에 변이를 넣고 src/tools/paint.test.ts 사본이 잡는지 본다.
// src는 고치지 않는다. 사본은 _workspace/tmp/qa-tools-paint-mut/m<N>/에 만들고 별도 vitest 설정으로 실행한다.
// 실행: node _workspace/qa-probes/tools-paint-mut-run.mjs
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT = join(ROOT, '_workspace/tmp/qa-tools-paint-mut');
const SRC = (f) => readFileSync(join(ROOT, 'src/tools', f), 'utf8');

const rewrite = (code) =>
  code.replaceAll("'../core/", "'../../../../src/core/").replaceAll("from './types'", "from '../../../../src/tools/types'");

/** [이름, 파일, 찾을 문자열, 바꿀 문자열] */
const MUTATIONS = [
  ['기준(변이 없음, 놓침이어야 정상)', 'pen.ts', 'const HIDDEN_LAYER_TEXT', 'const HIDDEN_LAYER_TEXT'],
  ['대칭 축 null을 가운데로 바꾸지 않음', 'pen.ts', 'return o.symmetryAxis2 ?? state.doc.width - 1;', 'return o.symmetryAxis2;'],
  ['필터에 대칭 축 대신 null', 'pen.ts', 'rasterApi.createPixelPerfect(mirrorAxis2)', 'rasterApi.createPixelPerfect(null)'],
  ['모든 브러시에 픽셀 퍼펙트', 'pen.ts', '&& opts.brushSize === 1 ?', '?'],
  ['스냅샷 대신 현재 셀로 restore', 'pen.ts', 'rasterApi.restore(s.cel, snap,', 'rasterApi.restore(s.cel, s.cel,'],
  ['트랜잭션 활성 검사 누락', 'pen.ts', 'if (s.tx.isActive() && ctx.history === s.history) return s;', 'return s;'],
  ['펜 clip 누락', 'pen.ts', 'clip: state.selection };', 'clip: null };'],
  ['up에서 commit 누락', 'pen.ts', 's.tx.commit();', ''],
  ['cancel 뒤 invalidate 누락', 'pen.ts', '      s.tx.cancel();\n      ctx.invalidate();', '      s.tx.cancel();'],
  ['오른쪽 버튼도 주 색', 'pen.ts', "(p.button === 2 ? state.secondary : state.primary)", '(state.primary)'],
  ['직선 보간 없이 끝점만', 'pen.ts', 'const pts = rasterApi.line(s.last, p);', 'const pts = [s.last, p];'],
  ['숨긴 레이어 경고 누락', 'pen.ts', "    ctx.dispatch({ type: 'notice.show', level: 'warn', text: HIDDEN_LAYER_TEXT });\n", ''],
  ['footprint 대칭 누락', 'pen.ts', 'const axis2 = mirrorAxis2Of(state);', 'const axis2 = null as number | null;'],
  ['채우기 모드 무시(항상 연속)', 'bucket.ts', 'mode: state.toolOptions.fillMode,', "mode: 'contiguous',"],
  ['채우기 clip 누락', 'bucket.ts', 'clip: state.selection,', 'clip: null,'],
  ['채우기 오른쪽 버튼 무시', 'bucket.ts', 'p.button === 2 ? state.secondary : state.primary', 'state.primary'],
  ['스포이트 투명 검사 누락', 'eyedropper.ts', 'if (c.a === 0) return;', ''],
  ['스포이트 오른쪽 버튼 무시', 'eyedropper.ts', "if (p.button === 2) ctx.dispatch({ type: 'color.setSecondary', color });\n    else ", ''],
  [
    '스포이트가 합성 대신 맨 위 레이어 셀을 읽음',
    'eyedropper.ts',
    'image = compositeApi.compositeFrame(state.doc, f);',
    'image = state.doc.layers[state.doc.layers.length - 1].cels.get(state.doc.frames[f].id) ?? null;',
  ],
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, 'vitest.config.mjs'),
  `export default { test: { root: ${JSON.stringify(ROOT)}, environment: 'node', include: ['_workspace/tmp/qa-tools-paint-mut/**/*.test.ts'] } };\n`,
);

const results = [];
MUTATIONS.forEach(([name, file, from, to], i) => {
  const dir = join(OUT, `m${i + 1}`);
  mkdirSync(dir, { recursive: true });
  for (const f of ['pen.ts', 'bucket.ts', 'eyedropper.ts']) {
    let code = rewrite(SRC(f));
    if (f === file) {
      if (!code.includes(from)) throw new Error(`변이 ${i + 1} '${name}': 찾을 문자열이 ${f}에 없음`);
      code = code.replace(from, to);
    }
    writeFileSync(join(dir, f), code);
  }
  writeFileSync(join(dir, 'paint.test.ts'), rewrite(SRC('paint.test.ts')));
  let out = '';
  let caught;
  try {
    out = execSync(`npx vitest run --config ${join(OUT, 'vitest.config.mjs')} ${dir}/paint.test.ts`, {
      cwd: ROOT,
      stdio: 'pipe',
      encoding: 'utf8',
    });
    caught = false;
  } catch (e) {
    out = String(e.stdout ?? '') + String(e.stderr ?? '');
    caught = true;
  }
  const m = out.match(/Tests\s+([^\n]+)/);
  results.push({ n: i + 1, name, caught, tests: m ? m[1].trim() : '(요약 없음)' });
});

for (const r of results) console.log(`m${r.n}\t${r.caught ? '잡힘' : '놓침'}\t${r.name}\t${r.tests}`);
const missed = results.filter((r) => !r.caught).length;
console.log(`합계: 변이 ${results.length}개, 잡힘 ${results.length - missed}, 놓침 ${missed}`);
