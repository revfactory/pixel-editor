// fix-store-mark-dirty 확인용 변이 시험. store.ts를 고친 사본을 만들어 store.test.ts가 잡아내는지 본다.
// 원본 소스는 건드리지 않는다. 실행: node _workspace/qa-probes/fix-store-mark-dirty/mutate.mjs
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const storeSrc = readFileSync(join(root, 'src/core/store.ts'), 'utf8');
const testSrc = readFileSync(join(root, 'src/core/store.test.ts'), 'utf8');

const ORIGINAL = `      if (state.dirty) return;
      commit({ ...state, dirty: true });
      emit({ keys: new Set<StateKey>(['dirty']), doc: null, live: false });`;
if (!storeSrc.includes(ORIGINAL)) throw new Error('markDirty 본문을 찾지 못했다');

const mutants = {
  'M0-원본대조': ORIGINAL,
  'M1-가드없음': ORIGINAL.replace('      if (state.dirty) return;\n', ''),
  'M2-revision증가': ORIGINAL.replace('{ ...state, dirty: true }', '{ ...state, dirty: true, revision: state.revision + 1 }'),
  'M3-keys에revision추가': ORIGINAL.replace("['dirty']", "['dirty', 'revision']"),
  'M4-doc변경알림': ORIGINAL.replace('doc: null', "doc: { kinds: ['replace'] }"),
  'M5-제자리수정': ORIGINAL.replace('commit({ ...state, dirty: true });', '(state as { dirty: boolean }).dirty = true;'),
  'M6-알림없음': ORIGINAL.replace("      emit({ keys: new Set<StateKey>(['dirty']), doc: null, live: false });", ''),
  'M7-알림두번': ORIGINAL + "\n      emit({ keys: new Set<StateKey>(['dirty']), doc: null, live: false });",
  'M8-live참': ORIGINAL.replace('live: false', 'live: true'),
  'M9-히스토리기록': ORIGINAL.replace(
    'commit({ ...state, dirty: true });',
    "history.execute({ label: 'x', apply() {}, revert() {}, change: { kinds: ['meta'] } } as never); commit({ ...state, dirty: true });",
  ),
};

const rewriteImports = (src) => src.replace(/from '\.\/(buffer|document|history|types|commands)'/g, "from '../../../../../src/core/$1'");

const results = [];
for (const [name, body] of Object.entries(mutants)) {
  const dir = join(here, 'mut', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'store.ts'), rewriteImports(storeSrc.replace(ORIGINAL, body)));
  writeFileSync(join(dir, 'store.test.ts'), rewriteImports(testSrc));
  let out = '';
  let killed = false;
  try {
    out = execSync(`npx vitest run ${join(dir, 'store.test.ts')} --reporter=dot`, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  } catch (e) {
    killed = true;
    out = String(e.stdout) + String(e.stderr);
  }
  const failed = [...out.matchAll(/(?:FAIL|×) +(?:\S*store\.test\.ts > )?(.*)$/gm)].map((m) => m[1].trim());
  results.push({ name, killed, failed: [...new Set(failed)] });
}
for (const r of results) {
  console.log(`${r.killed ? '잡음' : '놓침'}  ${r.name}`);
  for (const f of r.failed) console.log(`    - ${f}`);
}
