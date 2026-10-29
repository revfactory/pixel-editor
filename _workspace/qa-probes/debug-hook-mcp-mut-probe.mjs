// QA 확인용(debug-hook-mcp 1회차): 구현 담당 테스트가 놓친 변이를 QA 확인 테스트가 잡는지, m22를 색 변이로 다시 본다.
// 실행: node _workspace/qa-probes/debug-hook-mcp-mut-probe.mjs
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT = join(ROOT, '_workspace/tmp/qa-debug-hook-mcp-mut');
const UP = '../../../../src/';
const SRC = (f) => readFileSync(join(ROOT, 'src/debug', f), 'utf8');
const rewrite = (code) =>
  code
    .replaceAll("'../core/", `'${UP}core/`).replaceAll("'../io/", `'${UP}io/`).replaceAll("'../render/", `'${UP}render/`)
    .replaceAll("'../tools/", `'${UP}tools/`).replaceAll("'../ui/", `'${UP}ui/`).replaceAll("from './types'", `from '${UP}debug/types'`);
const probe = readFileSync(join(ROOT, '_workspace/qa-probes/debug-hook-mcp.probe.test.ts'), 'utf8')
  .replaceAll("'../../src/debug/hook'", "'./hook'")
  .replaceAll("'../../src/", `'${UP}`);
const M = [
  ['p9 null 범례를 투명으로 칠함', 'pixel-map.ts', 'const c = plan.colors.get(row[i]);', 'const c = plan.colors.get(row[i]) ?? { r: 0, g: 0, b: 0, a: 0 };', 'probe'],
  ['p21 가로선 주선 무시', 'preview-image.ts', 'const major = majorY || (onX && (x / scale) % MAJOR_EVERY === 0);', 'const major = onX && (x / scale) % MAJOR_EVERY === 0;', 'probe'],
  ['p25 배율 식에서 간격 무시', 'preview-image.ts', 'Math.floor((maxSize - (n - 1) * gap) / (n * W))', 'Math.floor(maxSize / (n * W))', 'probe'],
  ['p22 간격 열 색을 투명으로(구현 담당 테스트)', 'preview-image.ts', 'const GAP_COLOR = constColor(PREVIEW_IMAGE_COLORS.gap);', "const GAP_COLOR = constColor('#00000000');", 'impl'],
];
for (const [name, file, from, to, which] of M) {
  const dir = join(OUT, name.split(' ')[0]);
  mkdirSync(dir, { recursive: true });
  for (const f of ['hook.ts', 'pixel-map.ts', 'preview-image.ts']) {
    let code = rewrite(SRC(f));
    if (f === file) { if (!code.includes(from)) throw new Error(name); code = code.replace(from, to); }
    writeFileSync(join(dir, f), code);
  }
  const testFile = which === 'probe' ? 'probe.test.ts' : 'hook-mcp.test.ts';
  writeFileSync(join(dir, testFile), which === 'probe' ? probe : rewrite(SRC('hook-mcp.test.ts')));
  let res = '놓침';
  try {
    execSync(`npx vitest run --config ${join(OUT, 'vitest.config.mjs')} ${join(dir, testFile)}`, { cwd: ROOT, stdio: 'pipe' });
  } catch (e) {
    const out = String(e.stdout ?? '');
    res = '잡음 ' + (out.match(/Tests\s+.*$/m) ?? [''])[0] + ' ' + (out.match(/FAIL .*$/gm) ?? []).slice(0, 3).join(' | ');
  }
  console.log(`${name}\t${testFile}\t${res}`);
}
