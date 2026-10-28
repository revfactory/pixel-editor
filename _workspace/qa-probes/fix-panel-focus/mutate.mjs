// fix-panel-focus 확인용 변이 시험. layers-panel.ts·timeline-panel.ts를 고친 사본을 만들어
// timeline-panel.test.ts가 잡아내는지 본다. 원본 소스는 건드리지 않는다.
// 실행: node _workspace/qa-probes/fix-panel-focus/mutate.mjs
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const layersSrc = readFileSync(join(root, 'src/ui/layers-panel.ts'), 'utf8');
const timelineSrc = readFileSync(join(root, 'src/ui/timeline-panel.ts'), 'utf8');
const testSrc = readFileSync(join(root, 'src/ui/timeline-panel.test.ts'), 'utf8');

function rep(src, from, to) {
  if (!src.includes(from)) throw new Error(`찾지 못함: ${from}`);
  return src.replace(from, to);
}

const W_OPACITY = "  releaseFocusAfterPointer(opacity, { commit: 'change', area: opacityLabel });\n";
const W_VISIBLE = "    releaseFocusAfterPointer(visible, { commit: 'click' });\n";
const W_ONION = "  releaseFocusAfterPointer(onion, { commit: 'click', area: onionLabel });\n";
const W_BEFORE = "  releaseFocusAfterPointer(before, { commit: 'change', area: beforeLabel, waitForCommitInside: true });\n";
const W_AFTER = "  releaseFocusAfterPointer(after, { commit: 'change', area: afterLabel, waitForCommitInside: true });\n";

/** 각 변이: [layers 변환, timeline 변환] */
const mutants = {
  'M0-원본대조': [(s) => s, (s) => s],
  'M1-연결전부제거': [(s) => rep(rep(s, W_OPACITY, ''), W_VISIBLE, ''), (s) => rep(rep(rep(s, W_ONION, ''), W_BEFORE, ''), W_AFTER, '')],
  'M2-슬라이더연결만제거': [(s) => rep(s, W_OPACITY, ''), (s) => s],
  'M3-보이기연결만제거': [(s) => rep(s, W_VISIBLE, ''), (s) => s],
  'M4-어니언연결만제거': [(s) => s, (s) => rep(s, W_ONION, '')],
  'M5-이전select연결만제거': [(s) => s, (s) => rep(s, W_BEFORE, '')],
  'M6-다음select연결만제거': [(s) => s, (s) => rep(s, W_AFTER, '')],
  'M7-commit은항상해제': [(s) => rep(s, 'return { state: FOCUS_TRACK_IDLE, release: state.armed };\n    case \'pointerup\':', "return { state: FOCUS_TRACK_IDLE, release: true };\n    case 'pointerup':"), (s) => s],
  'M8-commit은해제안함': [(s) => rep(s, 'return { state: FOCUS_TRACK_IDLE, release: state.armed };\n    case \'pointerup\':', "return { state: FOCUS_TRACK_IDLE, release: false };\n    case 'pointerup':"), (s) => s],
  'M9-keydown무시': [(s) => rep(s, "    case 'keydown':\n      // 포인터로 누른 뒤라도 키를 누르면 그 뒤 change·click은 키보드 조작이다\n      return { state: FOCUS_TRACK_IDLE, release: false };", "    case 'keydown':\n      return { state, release: false };"), (s) => s],
  'M10-pointerup동기판단': [(s) => rep(s, "setTimeout(() => step({ type: 'pointerup' }), 0);", "step({ type: 'pointerup' });"), (s) => s],
  'M11-select펼침대기무시': [(s) => rep(s, 'releaseOnPointerUp: !(opts.waitForCommitInside === true && inside)', 'releaseOnPointerUp: true'), (s) => s],
  'M12-문서처리기안뗌': [(s) => rep(rep(s, "    doc.removeEventListener('pointerup', onPointerUp, true);\n", ''), "    doc.removeEventListener('pointercancel', onPointerUp, true);\n", ''), (s) => s],
  'M13-area무시': [(s) => rep(s, 'const area = opts.area ?? control;', 'const area = control;'), (s) => s],
  'M14-pointerup은해제안함': [(s) => rep(s, "      return { state: FOCUS_TRACK_IDLE, release: state.armed };\n  }\n}", "      return { state: FOCUS_TRACK_IDLE, release: false };\n  }\n}"), (s) => s],
};

const SRC = '../../../../../src';
const rewrite = (src) =>
  src
    .replace(/from '\.\.\/core\/([a-z-]+)'/g, `from '${SRC}/core/$1'`)
    .replace(/from '\.\/(types|keymap)'/g, `from '${SRC}/ui/$1'`);

const results = [];
for (const [name, [fl, ft]] of Object.entries(mutants)) {
  const dir = join(here, 'mut', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'layers-panel.ts'), rewrite(fl(layersSrc)));
  writeFileSync(join(dir, 'timeline-panel.ts'), rewrite(ft(timelineSrc)));
  writeFileSync(join(dir, 'timeline-panel.test.ts'), rewrite(testSrc));
  copyFileSync(join(root, 'src/ui/timeline.css'), join(dir, 'timeline.css'));
  let out = '';
  let killed = false;
  try {
    out = execSync(`npx vitest run ${join(dir, 'timeline-panel.test.ts')} --reporter=verbose`, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  } catch (e) {
    killed = true;
    out = String(e.stdout) + String(e.stderr);
  }
  const failed = [...out.matchAll(/^\s*(?:×|✗|FAIL) +(?:\S*timeline-panel\.test\.ts > )?(.*?)(?: \d+ms)?$/gm)].map((m) => m[1].trim());
  const summary = (out.match(/Tests\s+.*$/m) ?? ['?'])[0];
  results.push({ name, killed, summary, failed: [...new Set(failed)] });
}
const lines = [];
for (const r of results) {
  lines.push(`${r.killed ? '잡음' : '놓침'}  ${r.name}  (${r.summary.trim()})`);
  for (const f of r.failed) lines.push(`    - ${f}`);
}
const text = lines.join('\n');
writeFileSync(join(here, 'mutate.result.txt'), text + '\n');
console.log(text);
