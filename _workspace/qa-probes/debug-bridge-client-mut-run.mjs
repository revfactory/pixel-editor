// QA 확인용(debug-bridge-client 1회차): src/debug/bridge-client.ts 사본에 변이를 넣고
// 구현 담당의 src/debug/bridge-client.test.ts 사본이 잡는지 본다. src는 고치지 않는다.
// 사본은 _workspace/tmp/qa-bridge-client-mut/m<N>/에 만들고 별도 vitest 설정으로 실행한다.
// 실행: node _workspace/qa-probes/debug-bridge-client-mut-run.mjs
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT = join(ROOT, '_workspace/tmp/qa-bridge-client-mut');
const SRC = (f) => readFileSync(join(ROOT, 'src/debug', f), 'utf8');
const UP = '../../../../src/';

const rewrite = (code) =>
  code.replaceAll("'../ui/types'", `'${UP}ui/types'`).replaceAll("from './types'", `from '${UP}debug/types'`);

/** [이름, 찾을 문자열, 바꿀 문자열] — 모두 bridge-client.ts 대상 */
const MUTATIONS = [
  ['기준(변이 없음, 놓침이어야 정상)', 'const ACCENT_VAR', 'const ACCENT_VAR'],
  ['hasOwn 대신 in', 'return Object.hasOwn(BRIDGE_METHODS, name);', 'return name in BRIDGE_METHODS;'],
  ['최상위 null 유지', 'raw.map((v) => (v === null ? undefined : v))', 'raw.map((v) => v)'],
  ['undefined 결과를 null로 바꾸지 않음', 'result: value === undefined ? null : value', 'result: value'],
  ['Promise를 기다리지 않음', 'const value: unknown = await Reflect.apply(fn, api, args);', 'const value: unknown = Reflect.apply(fn, api, args);'],
  ['간격 +1000', 'delay = Math.min(delay * 2, BRIDGE_RETRY_MAX_MS);', 'delay = Math.min(delay + 1000, BRIDGE_RETRY_MAX_MS);'],
  ['간격 최대값 없음', 'delay = Math.min(delay * 2, BRIDGE_RETRY_MAX_MS);', 'delay = delay * 2;'],
  ['connecting 끊김에도 알림', 'if (wasConnected) notify(BRIDGE_NOTICES.disconnected);', 'notify(BRIDGE_NOTICES.disconnected);'],
  ['끊김 알림 없음', 'if (wasConnected) notify(BRIDGE_NOTICES.disconnected);', ''],
  ['label 무시', 'lastLabel = req.label ?? String(req.method);', 'lastLabel = String(req.method);'],
  ['요청 처리 뒤 onStatus 생략', 'lastLabel = req.label ?? String(req.method);\n      emit();', 'lastLabel = req.label ?? String(req.method);'],
  ['message 현재 소켓 검사 생략', "        onMessage: (data) => {\n          if (!current()) return;", '        onMessage: (data) => {'],
  ['close 현재 소켓 검사 생략', "        onClose: () => {\n          if (!current()) return;", '        onClose: () => {'],
  ['open 현재 소켓 검사 생략', "        onOpen: () => {\n          if (!current()) return;", '        onOpen: () => {'],
  ['조회 결과 stop 검사 생략', "      (s) => {\n        if (stopped || token !== attemptToken) return;", '      (s) => {'],
  ['stop 뒤 응답 전송', 'if (stopped || token !== socketToken || socket === null) return;', 'if (socket === null) return;'],
  ['hello보다 상태 먼저(연결 알림 생략)', '    emit();\n    notify(BRIDGE_NOTICES.connected);', '    emit();'],
  ['connected onStatus 생략', "    delay = BRIDGE_RETRY_MIN_MS;\n    emit();", '    delay = BRIDGE_RETRY_MIN_MS;'],
  ['간격 되돌리기 둘 다 생략', '    delay = BRIDGE_RETRY_MIN_MS;\n    emit();\n    notify', '    emit();\n    notify'],
  ['kind 검사 생략', "  if (!('kind' in msg) || msg.kind !== 'request') return null;", ''],
  ['title 주소 localhost', 'title: `MCP 브리지 ${BRIDGE_HOST}:', 'title: `MCP 브리지 localhost:'],
  ['처음 상태 적용 생략', '  apply(IDLE_STATUS);\n', ''],
  ['close·error 중복 허용', '      if (closed) return;\n      closed = true;', ''],
  ["cache no-store 생략", "win.fetch(BRIDGE_STATUS_PATH, { cache: 'no-store' })", 'win.fetch(BRIDGE_STATUS_PATH)'],
  ['200 검사 생략', 'if (res.status !== 200) throw', 'if (false) throw'],
  ['모듈 최상위 fetch 읽기', 'const ACCENT_VAR: UiThemeVar', 'const TOP_FETCH = globalThis.fetch;\nconst ACCENT_VAR: UiThemeVar'],
  ['문자열이 아닌 message 전달', "if (!closed && typeof event.data === 'string') handlers.onMessage(event.data);", 'if (!closed) handlers.onMessage(String(event.data));'],
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, 'vitest.config.mjs'),
  `export default { test: { root: ${JSON.stringify(ROOT)}, environment: 'node', include: ['_workspace/tmp/qa-bridge-client-mut/**/*.test.ts'] } };\n`,
);

const results = [];
MUTATIONS.forEach(([name, from, to], i) => {
  const dir = join(OUT, `m${i + 1}`);
  mkdirSync(dir, { recursive: true });
  let code = rewrite(SRC('bridge-client.ts'));
  if (!code.includes(from)) throw new Error(`변이 ${i + 1} '${name}': 찾을 문자열이 없음`);
  code = code.replace(from, to);
  writeFileSync(join(dir, 'bridge-client.ts'), code);
  // 테스트의 마지막 import 지정자 검사는 './types'·'../ui/types'만 허용하므로 사본에서는 그 단언만 경로를 맞춘다
  // rewrite가 '../ui/types'를 이미 바꾸므로 남은 './types' 비교만 맞춘다
  const test = rewrite(SRC('bridge-client.test.ts')).replace("s === './types'", `s === '${UP}debug/types'`);
  writeFileSync(join(dir, 'bridge-client.test.ts'), test);
  let caught = false;
  let detail = '';
  try {
    execSync(`npx vitest run --config ${join(OUT, 'vitest.config.mjs')} ${join(dir, 'bridge-client.test.ts')}`, { cwd: ROOT, stdio: 'pipe' });
  } catch (e) {
    caught = true;
    const out = String(e.stdout ?? '');
    detail = (out.match(/Tests\s+.*$/m) ?? [''])[0];
  }
  results.push({ n: i + 1, name, caught, detail });
});
for (const r of results) console.log(`m${r.n}\t${r.caught ? '잡음' : '놓침'}\t${r.name}\t${r.detail}`);
