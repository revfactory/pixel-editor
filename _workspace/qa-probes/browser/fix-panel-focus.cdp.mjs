// fix-panel-focus 브라우저 확인 드라이버(QA).
// 사용: node _workspace/qa-probes/browser/fix-panel-focus.cdp.mjs <vite 주소> <디버깅 포트>
// Chrome 헤드리스를 원격 디버깅으로 띄우고 CDP Input 도메인으로 실제 마우스·키 입력(trusted 이벤트)을 보낸다.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5211';
const port = Number(process.argv[3] ?? 9351);
const page = `${base}/_workspace/qa-probes/browser/fix-panel-focus.html`;
const profile = resolve('_workspace/tmp/chrome-qa-profile-fpf');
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
async function move(p) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); }
async function down(p, c = 1) { await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: c }); }
async function up(p, c = 1) { await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: c }); }
async function click(p) { await move(p); await down(p); await up(p); await sleep(50); }
async function drag(a, b) {
  await move(a); await down(a);
  for (let i = 1; i <= 5; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / 5, y: a.y, button: 'left', buttons: 1 });
  }
  await up(b); await sleep(50);
}
const KEYS = {
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  KeyB: { key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66, text: 'b' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
};
async function press(name) {
  const k = KEYS[name];
  await send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...k });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
  await sleep(50);
}
const snap = () => ev('__qa.snap()');

async function open(query) {
  await send('Page.navigate', { url: `${page}?${query}` });
  for (let i = 0; i < 50; i++) {
    await sleep(200);
    if (await ev(`document.getElementById('out')?.textContent === 'ready'`).catch(() => false)) return;
  }
  throw new Error('페이지 준비 안 됨');
}

const results = [];
let fails = 0;
function check(name, ok, detail) {
  if (!ok) fails++;
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
}

await send('Page.enable');
await send('Runtime.enable');

// 기준 4: 프레임 2개, 슬라이더를 마우스로 끌어 놓은 뒤 →
{
  await open('frames=2');
  const a = await ev(`__qa.center('.pxe-layer-opacity-range', 0.3)`);
  const b = await ev(`__qa.center('.pxe-layer-opacity-range', 0.6)`);
  await ev('__qa.clearLog()');
  await drag(a, b);
  const s1 = await snap();
  const log1 = await ev('__qa.log.join(" ")');
  await press('ArrowRight');
  const s2 = await snap();
  check('기준4 끌어 놓은 뒤 초점이 BODY', s1.focus === 'BODY', { s1, log1 });
  check('기준4 → 뒤 activeFrame=1, opacity·undoDepth 그대로', s2.activeFrame === 1 && s2.opacity === s1.opacity && s2.undoDepth === s1.undoDepth && s1.undoDepth === 1, { before: s1, after: s2 });
}

// 기준 4 보조: 값이 그대로인 누름(슬라이더를 누르고 같은 자리에서 뗌 → 두 번째는 값이 그대로라 change 없음)
{
  await open('frames=2');
  const a = await ev(`__qa.center('.pxe-layer-opacity-range', 0.5)`);
  await click(a);
  const s0 = await snap();
  await ev('__qa.clearLog()');
  // 같은 자리를 한 번 더 누름: 값이 같아 change가 없다
  await click(a);
  const s1 = await snap();
  const log1 = await ev('__qa.log.join(" ")');
  await press('ArrowRight');
  const s2 = await snap();
  check('보조 값이 그대로인 슬라이더 누름 뒤에도 초점이 풀리고 →가 다음 프레임', s1.focus === 'BODY' && s2.activeFrame === 1 && s2.opacity === s0.opacity && s2.undoDepth === s0.undoDepth, { s0, s1, s2, log1 });
}

// 기준 4 보조: '불투명도' label 글자를 누른 뒤 →
{
  await open('frames=2');
  const t = await ev(`__qa.textCenter('불투명도')`);
  await click(t);
  const s1 = await snap();
  await press('ArrowRight');
  const s2 = await snap();
  check("보조 '불투명도' 글자를 누른 뒤 →가 다음 프레임", s2.activeFrame === 1 && s2.opacity === s1.opacity && s2.undoDepth === s1.undoDepth, { s1, s2 });
}

// 기준 5: 보이기 체크박스를 마우스로 누른 뒤 Space(canvas-input 없음)
{
  await open('frames=1');
  const s0 = await snap();
  const p = await ev(`__qa.center('.pxe-layer-visible')`);
  await ev('__qa.clearLog()');
  await click(p);
  const s1 = await snap();
  const log1 = await ev('__qa.log.join(" ")');
  await press('Space');
  const s2 = await snap();
  check('기준5 누른 뒤 초점이 BODY', s1.focus === 'BODY' && s1.visible === false, { s1, log1 });
  check('기준5 Space 뒤 visible 그대로 false, undoDepth = 누르기 전 + 1', s2.visible === false && s2.undoDepth === s0.undoDepth + 1, { s0, s1, s2 });
}

// 기준 5 보조: 어니언 체크박스를 마우스로 누른 뒤 Space, 그리고 '어니언 스킨' 글자 누름
{
  await open('frames=1');
  const p = await ev(`__qa.center('.pxe-timeline-onion')`);
  await click(p);
  const s1 = await snap();
  await press('Space');
  const s2 = await snap();
  check('보조 어니언 체크박스 누른 뒤 Space가 다시 토글하지 않음', s1.onion.enabled === true && s2.onion.enabled === true && s1.focus === 'BODY', { s1, s2 });
  const t = await ev(`__qa.textCenter('어니언 스킨')`);
  await click(t);
  const s3 = await snap();
  await press('Space');
  const s4 = await snap();
  check("보조 '어니언 스킨' 글자 누른 뒤 Space가 다시 토글하지 않음", s3.onion.enabled === false && s4.onion.enabled === false && s3.focus === 'BODY', { s3, s4 });
}

// 기준 6: 펜이 아닌 도구에서 어니언 장 수 select를 마우스로 바꾼 뒤 B
// 헤드리스에서는 펼침 목록 항목을 CDP 마우스로 고를 수 없어, select를 실제 마우스로 누른 뒤(펼침)
// 목록에서 고른 결과를 value 설정 + change 이벤트로 흉내 낸다(맥 Chrome의 펼침 목록은 페이지 밖 창이라 페이지에는 change만 온다).
{
  await open('frames=1&tool=eraser');
  const p = await ev(`__qa.center('select[name=onion-before]')`);
  await ev('__qa.clearLog()');
  await click(p);
  await sleep(100);
  const s1 = await snap();
  const log1 = await ev('__qa.log.join(" ")');
  await ev(`(() => { const s = document.querySelector('select[name=onion-before]'); s.value = '2'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(50);
  const s2 = await snap();
  await press('KeyB');
  const s3 = await snap();
  check('기준6 select를 눌러 펼친 동안에는 초점이 select에 남음', s1.focus === 'SELECT[onion-before]', { s1, log1 });
  check("기준6 항목을 고른 뒤 초점 BODY, B 뒤 tool='pen'", s2.focus === 'BODY' && s2.onion.before === 2 && s3.tool === 'pen', { s2, s3 });
}

// 기준 7: Tab으로 불투명도 슬라이더에 초점을 옮긴 뒤 →
{
  await open('frames=2&opacity=0.5');
  let focus = null;
  for (let i = 0; i < 20; i++) {
    await press('Tab');
    focus = (await snap()).focus;
    if (focus === 'INPUT.pxe-layer-opacity-range') break;
  }
  const s1 = await snap();
  await press('ArrowRight');
  const s2 = await snap();
  check('기준7 Tab으로 슬라이더에 초점', focus === 'INPUT.pxe-layer-opacity-range', { s1 });
  check('기준7 → 뒤 불투명도 0.5→0.51, 초점 유지, activeFrame 그대로', s2.opacity === 0.51 && s2.focus === 'INPUT.pxe-layer-opacity-range' && s2.activeFrame === 0, { s1, s2 });
}

const text = results.join('\n') + `\n== ${fails === 0 ? '모두 통과' : `실패 ${fails}건`}\n`;
writeFileSync(resolve('_workspace/qa-probes/browser/fix-panel-focus.result.txt'), text);
console.log(text);
ws.close();
chrome.kill();
process.exit(fails === 0 ? 0 : 1);
