// QA 확인용(fix-bridge-server-tests 1회차): src/mcp/bridge-server.ts와 src/mcp/bridge-server.test.ts 사본에 변이를 넣고
// 구현 담당이 고친 시험이 그 변이를 잡는지 본다. src는 고치지 않는다.
// 사본은 _workspace/tmp/qa-bridge-server-tests-mut/m<N>/에 만들고 별도 vitest 설정으로 실행한다(npm test와 qa-probes 묶음 실행에 섞이지 않게).
// 실행: node _workspace/qa-probes/fix-bridge-server-tests-mut-run.mjs   (프로젝트 루트에서)
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT = join(ROOT, '_workspace/tmp/qa-bridge-server-tests-mut');
const SRC = (f) => readFileSync(join(ROOT, 'src/mcp', f), 'utf8');
const UP = '../../../../src/';

const rewrite = (code) =>
  code.replaceAll("'../debug/types'", `'${UP}debug/types'`).replaceAll("from './types'", `from '${UP}mcp/types'`);

/** [이름, 대상 파일('server'|'test'), 찾을 문자열, 바꿀 문자열, 잡아야 하는가] */
const MUTATIONS = [
  ['기준(변이 없음, 모두 통과해야 정상)', 'server', 'const HEALTH', 'const HEALTH', false],
  ['직전 버전 탭도 호환', 'server', 'const compatible = hookVersion === PXE_HOOK_VERSION;', 'const compatible = hookVersion >= PXE_HOOK_VERSION - 1;', true],
  ['target()이 호환 여부를 보지 않음', 'server', 'entry.info.compatible && entry.socket.readyState', 'entry.socket.readyState', true],
  ['호환 안 되는 탭 안내 로그 생략', 'server', "'이 탭은 쓰지 않는다. 에디터 탭을 새로 고쳐라.',", "'이 탭은 쓰지 않는다.',", true],
  ['안내 로그에 탭 버전 없음', 'server', '의 훅 버전 ${hookVersion}이 서버', '의 훅 버전이 서버', true],
  ['상태 경로 단언을 숫자 2로 되돌림', 'test', "toEqual({ name: 'pixel-editor-mcp', hookVersion: PXE_HOOK_VERSION });", "toEqual({ name: 'pixel-editor-mcp', hookVersion: 2 });", true],
  ['테스트 이름에 hookVersion: 2 표기', 'test', "it(\"hello {hookVersion: PXE_HOOK_VERSION, pageUrl:", "it(\"hello {hookVersion: 2, pageUrl:", true],
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, 'vitest.config.mjs'),
  `export default { test: { root: ${JSON.stringify(ROOT)}, environment: 'node', include: ['_workspace/tmp/qa-bridge-server-tests-mut/**/*.test.ts'] } };\n`,
);

const results = [];
MUTATIONS.forEach(([name, which, from, to, expectCaught], i) => {
  const dir = join(OUT, `m${i + 1}`);
  mkdirSync(dir, { recursive: true });
  let server = rewrite(SRC('bridge-server.ts'));
  let test = rewrite(SRC('bridge-server.test.ts'));
  if (which === 'server') {
    if (!server.includes(from)) throw new Error(`변이 ${i + 1} '${name}': 서버 사본에 찾을 문자열이 없음`);
    server = server.replace(from, to);
  } else {
    if (!test.includes(from)) throw new Error(`변이 ${i + 1} '${name}': 시험 사본에 찾을 문자열이 없음`);
    test = test.replace(from, to);
  }
  writeFileSync(join(dir, 'bridge-server.ts'), server);
  writeFileSync(join(dir, 'bridge-server.test.ts'), test);
  let caught = false;
  let detail = '';
  try {
    const out = execSync(`npx vitest run --config ${join(OUT, 'vitest.config.mjs')} ${join(dir, 'bridge-server.test.ts')}`, {
      cwd: ROOT,
      stdio: 'pipe',
    });
    detail = (String(out).match(/Tests\s+.*$/m) ?? [''])[0];
  } catch (e) {
    caught = true;
    const out = String(e.stdout ?? '');
    const failed = [...out.matchAll(/^\s+×\s+(.*?)\s+\d+ms$/gm)].map((m) => m[1].slice(0, 60));
    detail = `${(out.match(/Tests\s+.*$/m) ?? [''])[0]} | ${failed.join(' / ')}`;
  }
  results.push({ n: i + 1, name, caught, ok: caught === expectCaught, detail });
});
for (const r of results) console.log(`m${r.n}\t${r.caught ? '잡음' : '통과'}\t${r.ok ? '기대대로' : '기대와 다름'}\t${r.name}\t${r.detail}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
