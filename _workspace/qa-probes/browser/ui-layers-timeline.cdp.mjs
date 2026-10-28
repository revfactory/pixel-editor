// ui-layers-timeline 브라우저 확인 드라이버(QA).
// 사용: node _workspace/qa-probes/browser/ui-layers-timeline.cdp.mjs <vite 주소> <디버깅 포트>
// Chrome 헤드리스를 원격 디버깅으로 띄우고 CDP Input 도메인으로 실제 마우스·키 입력(trusted 이벤트)을 보낸다.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5199';
const port = Number(process.argv[3] ?? 9339);
const url = `${base}/_workspace/qa-probes/browser/ui-layers-timeline.html`;
const profile = resolve('_workspace/tmp/chrome-qa-profile-ult');
mkdirSync(profile, { recursive: true });

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--window-size=1000,800', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target = null;
for (let i = 0; i < 50 && target === null; i++) {
  await sleep(200);
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    target = list.find((t) => t.type === 'page') ?? null;
  } catch { /* 아직 안 떴다 */ }
}
if (target === null) { console.log('FAIL chrome 연결 실패'); chrome.kill(); process.exit(2); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((r) => pending.set(id, r));
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
}
async function click(p, count = 1) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  for (let c = 1; c <= count; c++) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: c });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: c });
  }
  await sleep(30);
}
const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
};
async function press(name) {
  const k = KEYS[name];
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
  await sleep(30);
}
async function type(text) { await send('Input.insertText', { text }); await sleep(20); }
const snap = () => ev('__qa.snap()');
const at = (sel) => ev(`__qa.rect(${JSON.stringify(sel)})`);
const btn = (root, label) => ev(`__qa.btnRect(${JSON.stringify(root)}, ${JSON.stringify(label)})`);

const results = [];
let fails = 0;
function check(name, ok, detail) {
  if (!ok) fails++;
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url });
for (let i = 0; i < 50; i++) {
  await sleep(200);
  const ready = await ev(`document.getElementById('out')?.textContent === 'ready'`).catch(() => false);
  if (ready) break;
}

// ── 레이어 패널 ──
let s = await snap();
check('L1 처음 행 1개(l1)', JSON.stringify(s.rowIds) === '["l1"]', s.rowIds);

await click(await btn('layers', '추가'));
s = await snap();
check('L2 추가(실제 클릭) → 행 l2,l1, 활성 l2', JSON.stringify(s.rowIds) === '["l2","l1"]' && s.activeLayerId === 'l2' && JSON.stringify(s.activeRow) === '["l2"]', s);
check('L2b 마우스로 누른 버튼은 포커스를 놓는다', s.focus === 'BODY.', s.focus);

// 활성이 아닌 행(l1)의 이름을 실제 더블클릭
await click(await at('[data-layer-id="l1"] .pxe-layer-name'), 2);
s = await snap();
check('L3 비활성 행 이름 더블클릭 → 선택되고 이름 입력칸에 포커스', s.activeLayerId === 'l1' && s.nameInput && s.focus.startsWith('INPUT'), { active: s.activeLayerId, input: s.nameInput, focus: s.focus });

await ev('__qa.selectAllInName()');
await type('몸통');
const depthBefore = (await snap()).undoDepth;
await press('Enter');
s = await snap();
check('L4 Enter → 이름 몸통, 입력칸 닫힘, 기록 1단계', s.layers[0].name === '몸통' && s.rowNames[1] === '몸통' && !s.nameInput && s.undoDepth === depthBefore + 1, { names: s.rowNames, depth: s.undoDepth });
check('L4b 입력칸 Enter가 window 단축키로 번지지 않는다', !(await ev('__qa.windowKeys.join()')).includes('Enter'), await ev('__qa.windowKeys.join()'));
await ev('__qa.undo()');
s = await snap();
check('L4c 이름 실행 취소 → 레이어 1', s.layers[0].name === '레이어 1' && s.rowNames[1] === '레이어 1', s.rowNames);

await click(await at('[data-layer-id="l1"] .pxe-layer-name'), 2);
await ev('__qa.selectAllInName()');
await type('바뀌면 안 됨');
const depthEsc = (await snap()).undoDepth;
await press('Escape');
s = await snap();
check('L5 Esc → 원래 이름 유지, 기록 없음, 입력칸 닫힘', s.layers[0].name === '레이어 1' && s.rowNames[1] === '레이어 1' && !s.nameInput && s.undoDepth === depthEsc, { names: s.rowNames, depth: s.undoDepth });

// 이름 입력 중 다른 버튼을 누르면 blur로 확정된다
await click(await at('[data-layer-id="l1"] .pxe-layer-name'), 2);
await ev('__qa.selectAllInName()');
await type('외곽선');
await click(await btn('layers', '추가'));
s = await snap();
check('L6 입력 중 추가 버튼 → 이름 확정 후 l1 위에 새 레이어', s.layers[0].name === '외곽선' && JSON.stringify(s.rowIds) === '["l2","l3","l1"]', { rows: s.rowIds, names: s.rowNames });
await ev('__qa.undo()');
await ev('__qa.undo()');
s = await snap();
check('L6b 실행 취소 2번 → l2,l1, 이름 레이어 1', JSON.stringify(s.rowIds) === '["l2","l1"]' && s.layers[0].name === '레이어 1', { rows: s.rowIds, names: s.rowNames, active: s.activeLayerId });

// 위로·아래로
await click(await at('[data-layer-id="l1"] .pxe-layer-name'));
let up = await btn('layers', '위로');
let down = await btn('layers', '아래로');
check('L7 맨 아래 활성 → 아래로 disabled, 위로 enabled', down.disabled && !up.disabled, { up, down });
await click(up);
s = await snap();
check('L7b 위로 → 화면 l1,l2', JSON.stringify(s.rowIds) === '["l1","l2"]' && s.activeLayerId === 'l1', s.rowIds);
up = await btn('layers', '위로');
check('L7c 맨 위로 올라가면 위로 disabled', up.disabled, up);
await ev('__qa.undo()');
s = await snap();
check('L7d 실행 취소 → l2,l1', JSON.stringify(s.rowIds) === '["l2","l1"]', s.rowIds);

await click(await at('[data-layer-id="l2"]'));
await click(await btn('layers', '아래로'));
s = await snap();
check('L8 l2 아래로 → l1,l2', JSON.stringify(s.rowIds) === '["l1","l2"]', s.rowIds);
await ev('__qa.undo()');
s = await snap();
check('L8b 실행 취소 → l2,l1', JSON.stringify(s.rowIds) === '["l2","l1"]', s.rowIds);

await click(await btn('layers', '삭제'));
s = await snap();
const delBtn = await btn('layers', '삭제');
check('L9 삭제 → 행 1개, 삭제 disabled', s.rowIds.length === 1 && delBtn.disabled, { rows: s.rowIds, delBtn });
await ev('__qa.undo()');
s = await snap();
check('L9b 삭제 실행 취소 → 행 2개', s.rowIds.length === 2, s.rowIds);

// 버튼을 마우스로 누른 뒤 Space: 버튼이 다시 눌리지 않는다
const countBefore = (await snap()).layers.length;
await click(await btn('layers', '추가'));
await press('Space');
s = await snap();
check('L10 추가 클릭 뒤 Space → 레이어가 한 번만 추가', s.layers.length === countBefore + 1, s.layers.length);
await ev('__qa.undo()');

// 보이기 체크박스 실제 클릭, 이어서 Space
const activeBeforeVis = (await snap()).activeLayerId;
await click(await at('[data-layer-id="l1"] .pxe-layer-visible'));
s = await snap();
check('L11 보이기 체크 해제 → l1 visible false, 행 선택은 그대로', s.layers.find((l) => l.id === 'l1').visible === false && s.activeLayerId === activeBeforeVis, { layers: s.layers, active: s.activeLayerId, focus: s.focus });
await press('Space');
s = await snap();
results.push(`INFO L11b 체크박스 클릭 뒤 포커스=${s.focus}, Space 뒤 l1 visible=${s.layers.find((l) => l.id === 'l1').visible}`);
await ev('__qa.undo()');
s = await snap();
if (s.layers.find((l) => l.id === 'l1').visible === false) await ev('__qa.undo()');

// 불투명도 슬라이더 실제 클릭
const depthOp = (await snap()).undoDepth;
const r = await ev(`(() => { const e = document.querySelector('.pxe-layer-opacity-range').getBoundingClientRect(); return { x: e.left + e.width * 0.3, y: e.top + e.height / 2 }; })()`);
await click(r);
s = await snap();
const act = s.layers.find((l) => l.id === s.activeLayerId);
check('L12 슬라이더 클릭 → 활성 레이어 불투명도가 바뀌고 기록 1단계', act.opacity < 1 && s.undoDepth === depthOp + 1, { opacity: act.opacity, depth: s.undoDepth, focus: s.focus });
results.push(`INFO L12b 슬라이더 클릭 뒤 포커스=${s.focus}`);
await ev('__qa.undo()');

// ── 타임라인 ──
s = await snap();
check('T1 칸 1개 = frames 1개', s.cells.length === 1 && s.frames.length === 1 && s.cells[0].frame === '0', s.cells);
await click(await btn('timeline', '추가'));
await click(await btn('timeline', '복제'));
s = await snap();
check('T2 추가·복제 → 칸 3개 = frames 3개, 활성 2', s.cells.length === s.frames.length && s.frames.length === 3 && s.activeFrame === 2 && s.cells[2].active, { cells: s.cells, active: s.activeFrame });
check('T2b data-frame 0부터, 번호 1부터', s.cells.map((c) => c.frame + ':' + c.text).join() === '0:1100ms,1:2100ms,2:3100ms', s.cells.map((c) => c.frame + ':' + c.text));

await click(await at('[data-frame="0"]'));
s = await snap();
check('T3 칸 0 실제 클릭 → activeFrame 0, 활성 칸 0', s.activeFrame === 0 && s.cells[0].active && !s.cells[2].active, { active: s.activeFrame, cells: s.cells });
const left = await btn('timeline', '←');
check('T3b 처음 칸에서 ← disabled', left.disabled, left);

await click(await at('.pxe-timeline-duration'));
await ev('__qa.setDurationSelectAll()');
await type('250');
await press('Enter');
s = await snap();
check('T4 시간 250 Enter → frames[0] 250, 칸 표시 250ms, 입력칸을 떠남', s.frames[0].duration === 250 && s.cells[0].text === '1250ms' && !s.focus.startsWith('INPUT'), { frames: s.frames, cell: s.cells[0], focus: s.focus });
check('T4b 시간 입력 Enter가 window 단축키(재생)로 번지지 않는다', !s.playing, s.playing);
await ev('__qa.undo()');
s = await snap();
check('T4c 실행 취소 → frames[0] 100, 입력칸 100', s.frames[0].duration === 100 && s.duration === '100', { frames: s.frames, duration: s.duration });

await click(await at('.pxe-timeline-duration'));
await ev('__qa.setDurationSelectAll()');
await type('abc');
await press('Enter');
s = await snap();
check('T5 abc Enter → 오류 표시, 시간 그대로', s.durationInvalid && s.frames[0].duration === 100, { invalid: s.durationInvalid, frames: s.frames });
await press('Escape');
s = await snap();
check('T5b Esc → 상태 값으로 되돌리고 오류 해제', s.duration === '100' && !s.durationInvalid, { duration: s.duration, invalid: s.durationInvalid });

await click(await at('.pxe-timeline-duration'));
await ev('__qa.setDurationSelectAll()');
await type('300');
await click(await at('[data-frame="1"]'));
s = await snap();
check('T6 300 입력 중 칸 1 클릭 → 프레임 0이 300(입력하던 프레임), activeFrame 1, 입력칸은 프레임 1 시간', s.frames[0].duration === 300 && s.activeFrame === 1 && s.duration === String(s.frames[1].duration), { frames: s.frames, active: s.activeFrame, duration: s.duration });

await click(await at('.pxe-timeline-duration'));
await ev('__qa.setDurationSelectAll()');
await type('5');
await press('Enter');
s = await snap();
check('T6b 5 Enter → 10으로 잘려 반영', s.frames[1].duration === 10 && s.duration === '10', { frames: s.frames, duration: s.duration });

await click(await at('.pxe-timeline-onion'));
s = await snap();
check('T7 어니언 체크박스 실제 클릭 → onion.enabled true', s.onion.enabled === true && s.onionChecked, s.onion);
await click(await at('.pxe-timeline-onion'));
s = await snap();
check('T7b 다시 클릭 → false', s.onion.enabled === false && !s.onionChecked, s.onion);

const play = await at('[data-action="preview.togglePlay"]');
await click(play);
s = await snap();
check('T8 재생 버튼 실제 클릭 → playing true, 문구 정지', s.playing === true && s.playLabel === '정지', { playing: s.playing, label: s.playLabel });
await press('Space');
s = await snap();
check('T8b 재생 버튼 클릭 뒤 Space → 버튼이 다시 눌리지 않음', s.playing === true, s.playing);
await click(play);
s = await snap();
check('T8c 다시 클릭 → playing false, 문구 재생', s.playing === false && s.playLabel === '재생', { playing: s.playing, label: s.playLabel });

await click(await btn('timeline', '삭제'));
s = await snap();
check('T9 삭제 → 칸 2개 = frames 2개', s.cells.length === 2 && s.frames.length === 2, { cells: s.cells.length, frames: s.frames.length });

// 프레임이 많을 때 칸 줄만 가로로 넘친다
await ev(`(() => { for (let i = 0; i < 30; i++) __qa.actionsApi.apply(__qa.store, { type: 'frame.add' }); })()`);
s = await snap();
check('T10 프레임 32개 → 칸 32개, 칸 줄만 가로 스크롤, 패널은 640px 안', s.cells.length === 32 && s.stripOverflow.stripScrollW > s.stripOverflow.stripClientW && s.stripOverflow.panelW <= 640, s.stripOverflow);
check('T10b 활성 칸(마지막에 추가한 칸)이 활성 표시', s.cells[s.activeFrame].active, s.activeFrame);

await send('Page.captureScreenshot', { format: 'png' }).then(async (r) => {
  const { writeFileSync } = await import('node:fs');
  writeFileSync('_workspace/qa-probes/browser/ui-layers-timeline.png', Buffer.from(r.result.data, 'base64'));
});

console.log(`RESULT ${fails === 0 ? 'ALL PASS' : fails + ' FAIL'}`);
console.log(results.join('\n'));
ws.close();
chrome.kill();
process.exit(fails === 0 ? 0 : 1);
