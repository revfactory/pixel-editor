// QA 확인용(tools-doc 2회차): src/mcp/tools-doc.ts 사본에 변이를 넣고 src/mcp/tools-doc.test.ts 사본이 잡는지 본다.
// src는 고치지 않는다. 사본은 _workspace/tmp/qa-tools-doc-mut/m<N>/에 만들고 별도 vitest 설정으로 실행한다.
// 실행: node _workspace/qa-probes/tools-doc-mut-run.mjs
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT = join(ROOT, '_workspace/tmp/qa-tools-doc-mut');
const SRC = (f) => readFileSync(join(ROOT, 'src/mcp', f), 'utf8');
const UP = '../../../../src/';

const rewrite = (code) =>
  code
    .replaceAll("'../core/", `'${UP}core/`)
    .replaceAll("'../debug/", `'${UP}debug/`)
    .replaceAll("from './types'", `from '${UP}mcp/types'`)
    .replaceAll("from './files'", `from '${UP}mcp/files'`)
    .replaceAll("from './headless'", `from '${UP}mcp/headless'`)
    .replaceAll("from './router'", `from '${UP}mcp/router'`)
    .replaceAll("from './tool-kit'", `from '${UP}mcp/tool-kit'`)
    .replaceAll("new URL('../../', import.meta.url)", "new URL('../../../../', import.meta.url)");

/** [이름, 찾을 문자열, 바꿀 문자열] */
const MUTATIONS = [
  ['기준(변이 없음, 놓침이어야 정상)', 'const NAME_MAX = 64;', 'const NAME_MAX = 64;'],
  ['failAfter가 알림을 버림', 'if (acq.switched === null) return kit.fail(message);', 'return kit.fail(message);'],
  ['failAfter 문구에서만 알림 뺌(구조 필드는 유지)', 'kit.fail(`대상이 바뀌었다: ${acq.switched}\\n이번 호출은 실패했다: ${message}`)', 'kit.fail(message)'],
  ['failAfter 구조 필드에서만 알림 뺌(문구는 유지)', 'structuredContent: { ...base.structuredContent, targetSwitched: acq.switched }', 'structuredContent: { ...base.structuredContent }'],
  ['withTarget catch가 kit.fail', 'return fail(errorText(e));', 'return deps.kit.fail(errorText(e));'],
  ['withTarget catch 제거(guard로 올림)', '  } catch (e) {\n    return fail(errorText(e));\n  }', '  } finally {\n  }'],
  ['editor_status catch가 kit.fail', 'return failAfter(kit, acq, errorText(e));', 'return kit.fail(errorText(e));'],
  ['doc_new 공백 이름이 kit.fail', "return fail(`name이 공백뿐이다. 1~${NAME_MAX}자 이름을 주거나", "return kit.fail(`name이 공백뿐이다. 1~${NAME_MAX}자 이름을 주거나"],
  ['doc_new dirty가 kit.fail', '        if (before.dirty && args.discard !== true) {\n          return fail(', '        if (before.dirty && args.discard !== true) {\n          return kit.fail('],
  ['doc_new 액션 실패가 kit.fail', "if (!r.ok) return fail(failText(r, '새 문서 만들기'));", "if (!r.ok) return kit.fail(failText(r, '새 문서 만들기'));"],
  ['doc_rename 공백이 kit.fail', "if (args.name.trim() === '') return fail(`name이 공백뿐이다. 공백이 아닌", "if (args.name.trim() === '') return kit.fail(`name이 공백뿐이다. 공백이 아닌"],
  ['doc_rename 액션 실패가 kit.fail', "if (!r.ok) return fail(failText(r, '문서 이름 바꾸기'));", "if (!r.ok) return kit.fail(failText(r, '문서 이름 바꾸기'));"],
  ['undo/redo 빈 기록이 kit.fail', 'if (depth === 0) return fail(spec.emptyMessage);', 'if (depth === 0) return kit.fail(spec.emptyMessage);'],
  ['undo/redo 첫 단계 실패가 kit.fail', 'if (count === 0 && stopped !== null) return fail(stopped);', 'if (count === 0 && stopped !== null) return kit.fail(stopped);'],
  ['notice show text 없음이 kit.fail', "if (args.text === undefined) return fail(`op 'show'에는", "if (args.text === undefined) return kit.fail(`op 'show'에는"],
  ['notice show 공백 text가 kit.fail', "return fail('text가 공백뿐이다.", "return kit.fail('text가 공백뿐이다."],
  ['notice clear 여분 값이 kit.fail', "return fail(`op 'clear'는 ${extra}", "return kit.fail(`op 'clear'는 ${extra}"],
  ['notice 액션 실패가 kit.fail', "if (!r.ok) return fail(failText(r, '알림 바꾸기'));", "if (!r.ok) return kit.fail(failText(r, '알림 바꾸기'));"],
  ['autosave 실패가 kit.fail', "if (!r.ok) return fail(failText(r, '자동 저장 기록 처리'));", "if (!r.ok) return kit.fail(failText(r, '자동 저장 기록 처리'));"],
  ['hover를 빼지 않음', 'withoutHover(await acq.target.summary())', 'await acq.target.summary()'],
  ['status.current null 조기 반환 제거', 'if (status.current === null) return kit.ok(null, { status, summary: null });', ''],
  ['transfer 무시', 'transfer: args.transfer === true', 'transfer: false'],
  ['dirty 검사 제거', 'if (before.dirty && args.discard !== true) {', 'if (false) {'],
  ['palette 무시', "...(args.palette === undefined ? {} : { palette: args.palette.map((c) => kit.hexToRgba(c)) }),", ''],
  ['clear 여분 값 검사 제거', 'if (extra !== null) {', 'if (false) {'],
  ['steps 상한 깊이로 자르지 않음', 'const want = Math.min(args.steps ?? 1, depth);', 'const want = args.steps ?? 1;'],
  ['doc_rename 결과에 changeInfo 빠짐', 'return kit.ok(acq, { ...info, name: after.name, ...messageOf(r) });', 'return kit.ok(acq, { name: after.name, ...messageOf(r) });'],
  ['notice level 무시', "level: args.level ?? 'info'", "level: 'info'"],
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, 'vitest.config.mjs'),
  `export default { test: { root: ${JSON.stringify(ROOT)}, environment: 'node', include: ['_workspace/tmp/qa-tools-doc-mut/**/*.test.ts'] } };\n`,
);

const results = [];
MUTATIONS.forEach(([name, from, to], i) => {
  const dir = join(OUT, `m${i}`);
  mkdirSync(dir, { recursive: true });
  let code = rewrite(SRC('tools-doc.ts'));
  if (!code.includes(from)) throw new Error(`변이 ${i} '${name}': 찾을 문자열이 없음`);
  code = code.replace(from, to);
  writeFileSync(join(dir, 'tools-doc.ts'), code);
  writeFileSync(join(dir, 'tools-doc.test.ts'), rewrite(SRC('tools-doc.test.ts')));
  let caught = false;
  let detail = '';
  try {
    const out = execSync(`npx vitest run --config ${join(OUT, 'vitest.config.mjs')} ${join(dir, 'tools-doc.test.ts')}`, {
      cwd: ROOT,
      stdio: 'pipe',
    });
    detail = (String(out).match(/Tests\s+.*$/m) ?? [''])[0];
  } catch (e) {
    caught = true;
    const out = String(e.stdout ?? '');
    detail = (out.match(/Tests\s+.*$/m) ?? [''])[0];
  }
  results.push({ n: i, name, caught, detail });
  console.log(`m${i}\t${caught ? '잡음' : '놓침'}\t${name}\t${detail.trim()}`);
});
const missed = results.filter((r) => !r.caught && r.n !== 0);
console.log(`\n변이 ${results.length - 1}개 중 놓침 ${missed.length}개: ${missed.map((m) => `m${m.n}`).join(', ')}`);
