// 통합 검증(개정 5): 실시간·헤드리스 세션 결과와 내보낸 파일을 비교한다.
// 사용법: node compare.mjs <live 세션 폴더> <headless 세션 폴더> <live 파일 폴더> <headless 파일 폴더>
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const [liveDir, headDir, liveOut, headOut] = process.argv.slice(2);
const load = (d) => JSON.parse(readFileSync(join(d, 'session.json'), 'utf8'));
const L = load(liveDir), H = load(headDir);
const stepsOf = (s) => (s.records ?? s.steps ?? s).filter((x) => x.label && x.label.startsWith('S'));
const ls = stepsOf(L), hs = stepsOf(H);
// 대상마다 달라도 되는 값: target, revision(탭은 이전 작업으로 revision이 다르다), targetSwitched, 경로(폴더가 다르다), status, label
const IGNORE = new Set(['target', 'revision', 'targetSwitched', 'path', 'status', 'summary']);
function norm(v, dirA, dirB) {
  if (Array.isArray(v)) return v.map((x) => norm(x, dirA, dirB));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!IGNORE.has(k)) o[k] = norm(x, dirA, dirB);
    return o;
  }
  if (typeof v === 'string') return v.split(dirA).join('<OUT>').split(dirB).join('<OUT>');
  return v;
}
let diff = 0;
for (let i = 0; i < Math.max(ls.length, hs.length); i++) {
  const a = ls[i], b = hs[i];
  const sa = JSON.stringify(norm(a?.structuredContent ?? a?.text ?? null, liveOut, headOut));
  const sb = JSON.stringify(norm(b?.structuredContent ?? b?.text ?? null, headOut, liveOut));
  const same = sa === sb && a?.isError === b?.isError;
  if (!same) diff++;
  console.log(`${same ? 'SAME' : 'DIFF'} ${a?.label ?? b?.label}`);
  if (!same) { console.log('  live    :', sa.slice(0, 600)); console.log('  headless:', sb.slice(0, 600)); }
}
// 이미지 비교
for (const d of [liveDir, headDir]) if (!existsSync(join(d, 'images'))) console.log('이미지 폴더 없음', d);
const li = readdirSync(join(liveDir, 'images')).sort(), hi = readdirSync(join(headDir, 'images')).sort();
for (let i = 0; i < Math.max(li.length, hi.length); i++) {
  const same = li[i] && hi[i] && Buffer.compare(readFileSync(join(liveDir, 'images', li[i])), readFileSync(join(headDir, 'images', hi[i]))) === 0;
  if (!same) diff++;
  console.log(`${same ? 'SAME' : 'DIFF'} image ${li[i]} / ${hi[i]}`);
}
// 파일 비교
const lf = readdirSync(liveOut).sort(), hf = readdirSync(headOut).sort();
console.log('files live', lf.join(','), '| headless', hf.join(','));
for (const f of new Set([...lf, ...hf])) {
  const a = join(liveOut, f), b = join(headOut, f);
  const same = existsSync(a) && existsSync(b) && Buffer.compare(readFileSync(a), readFileSync(b)) === 0;
  if (!same) diff++;
  console.log(`${same ? 'SAME' : 'DIFF'} file ${f} (${existsSync(a) ? readFileSync(a).length : '-'} / ${existsSync(b) ? readFileSync(b).length : '-'} bytes)`);
}
console.log(`차이 ${diff}건`);
