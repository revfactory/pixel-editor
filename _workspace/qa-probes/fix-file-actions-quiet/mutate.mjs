// fix-file-actions-quiet(R6-W1) 1회차 확인용 변이 시험.
// src/app/file-actions.ts·autosave.ts 사본에 결함을 하나씩 넣고 file-actions.test.ts 사본이 잡는지 본다.
// 원본 소스는 건드리지 않는다. 실행: node _workspace/qa-probes/fix-file-actions-quiet/mutate.mjs
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const read = (f) => readFileSync(join(root, 'src/app', f), 'utf8');
const UP = '../../../../../src/';

// 사본 위치(_workspace/qa-probes/fix-file-actions-quiet/mut/<이름>/)에서 원본 모듈을 가리키게 한다.
// autosave·file-actions는 사본끼리 import하게 그대로 둔다
const rewrite = (code) =>
  code
    .replace(/from '\.\.\/(core|io|tools|ui|render|debug)\//g, `from '${UP}$1/`)
    .replace(/from '\.\/(types|browser-files)'/g, `from '${UP}app/$1'`);

const FA = 'file-actions.ts';
const AS = 'autosave.ts';

/** [이름, 파일, 찾을 문자열, 바꿀 문자열] */
const MUTATIONS = [
  ['M0-원본대조', FA, 'const interactive = deps.interactive !== false;', 'const interactive = deps.interactive !== false;'],
  ['F1-interactive항상true', FA, 'const interactive = deps.interactive !== false;', 'const interactive = true;'],
  ['F2-생략을false로봄', FA, 'const interactive = deps.interactive !== false;', 'const interactive = deps.interactive === true;'],
  ['F3-조용한실패에알림없음', FA, "      try {\n        notice('error', message);\n      } catch {\n        // 알림이 실패해도", "      try {\n      } catch {\n        // 알림이 실패해도"],
  ['F4-조용한실패도대화상자호출(기다리지않음)', FA, "    if (!interactive) {\n      try {", "    if (!interactive) {\n      void dialogs.message(message, 'error');\n      try {"],
  ['F5-palette.import누락', FA, "  'palette.import',\n]);", ']);'],
  ['F6-file.exportSheet누락', FA, "  'file.exportSheet',\n", ''],
  ['F7-file.open누락', FA, "  'file.open',\n", ''],
  ['F8-거절에알림추가', FA, 'if (!interactive && NEEDS_DIALOG.has(action.type)) return fail(FILE_ACTION_NEEDS_DIALOG_MESSAGE);', "if (!interactive && NEEDS_DIALOG.has(action.type)) { notice('error', FILE_ACTION_NEEDS_DIALOG_MESSAGE); return fail(FILE_ACTION_NEEDS_DIALOG_MESSAGE); }"],
  ['F9-file.save도거절', FA, "  'file.new',\n", "  'file.new',\n  'file.save',\n"],
  ['F10-기록없음에배너유지', FA, '      hideBanner();\n      return failWithDialog', '      return failWithDialog'],
  ['F11-깨진기록에배너숨김', FA, "if (!parsed.ok) return failWithDialog(`자동 저장 기록을 열 수 없습니다: ${parsed.error}`);", "if (!parsed.ok) { hideBanner(); return failWithDialog(`자동 저장 기록을 열 수 없습니다: ${parsed.error}`); }"],
  ['F12-조용한실패문구바꿈', FA, '      return fail(message);\n    }\n    try {', "      return fail('실패했습니다');\n    }\n    try {"],
  ['F13-거절을interactive와무관하게', FA, 'if (!interactive && NEEDS_DIALOG.has(action.type))', 'if (NEEDS_DIALOG.has(action.type))'],
  ['F14-조용한실패알림level이warn', FA, "      try {\n        notice('error', message);\n      } catch {\n        // 알림이 실패해도", "      try {\n        notice('warn', message);\n      } catch {\n        // 알림이 실패해도"],
  ['A1-saveNow타이머안지움', AS, '      if (stopped) return;\n      // 대기 중인 저장은 지금 쓰는 기록에 포함되므로 다시 쓰지 않게 지운다\n      cancelTimer();', '      if (stopped) return;'],
  ['A2-saveNow획도중에도씀', AS, '      if (inTransaction()) {\n        schedule();\n        return;\n      }\n      // 배너가', '      // 배너가'],
  ['A3-saveNow stop무시', AS, '    saveNow(): void {\n      if (stopped) return;', '    saveNow(): void {'],
  ['A4-saveNow대기있을때만씀', AS, '    saveNow(): void {\n      if (stopped) return;', '    saveNow(): void {\n      if (stopped || timer === null) return;'],
  ['A5-saveNow획도중다시시도안함', AS, '      if (inTransaction()) {\n        schedule();\n        return;\n      }\n      // 배너가', '      if (inTransaction()) {\n        return;\n      }\n      // 배너가'],
  ['A6-saveNow획도중쓰고다시예약(flush처럼)', AS, '      if (inTransaction()) {\n        schedule();\n        return;\n      }\n      // 배너가', '      if (inTransaction()) {\n        write();\n        schedule();\n        return;\n      }\n      // 배너가'],
  ['A7-saveNow revision0건너뜀', AS, '      // 배너가 떠 있는 동안 지나간 변경은', '      if (store.getState().revision === 0) return;\n      // 배너가 떠 있는 동안 지나간 변경은'],
  ['A8-saveNow바로쓰지않고예약만', AS, '      // 배너가 떠 있는 동안 지나간 변경은 revision 비교로 알 수 없으므로 비교 없이 쓴다\n      write();', '      schedule();'],
  ['A9-saveNow쓰기실패를매번경고', AS, '    saveNow(): void {\n      if (stopped) return;', '    saveNow(): void {\n      if (stopped) return;\n      warned = false;'],
];

const sources = { [FA]: read(FA), [AS]: read(AS) };
const testSrc = read('file-actions.test.ts');

const results = [];
for (const [name, file, from, to] of MUTATIONS) {
  if (!sources[file].includes(from)) throw new Error(`변이 '${name}': 찾을 문자열이 없음`);
  const dir = join(here, 'mut', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of [FA, AS]) {
    const code = f === file ? sources[f].replace(from, to) : sources[f];
    writeFileSync(join(dir, f), rewrite(code));
  }
  writeFileSync(join(dir, 'file-actions.test.ts'), rewrite(testSrc));
  let out = '';
  let killed = false;
  try {
    out = execSync(`npx vitest run ${join(dir, 'file-actions.test.ts')} --reporter=verbose`, {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true' },
    });
  } catch (e) {
    killed = true;
    out = String(e.stdout) + String(e.stderr);
  }
  const failed = [...out.matchAll(/^\s*(?:×|✗|FAIL)\s+(.*)$/gm)].map((m) => m[1].replace(/^.*file-actions\.test\.ts > /, '').trim());
  const summary = (out.match(/Tests\s+.*$/m) ?? [''])[0];
  results.push({ name, killed, summary, failed: [...new Set(failed)].slice(0, 6) });
}
for (const r of results) {
  console.log(`${r.killed ? '잡음' : '놓침'}  ${r.name}  ${r.summary}`);
  for (const f of r.failed) console.log(`    - ${f.slice(0, 160)}`);
}
