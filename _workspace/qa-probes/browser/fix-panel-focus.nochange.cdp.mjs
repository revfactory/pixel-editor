// fix-panel-focus 브라우저 확인 드라이버(QA): select를 펼쳤다가 값을 바꾸지 않고 닫는 경우.
// 사용: node _workspace/qa-probes/browser/fix-panel-focus.cdp.mjs <vite 주소> <디버깅 포트>
// Chrome 헤드리스를 원격 디버깅으로 띄우고 CDP Input 도메인으로 실제 마우스·키 입력(trusted 이벤트)을 보낸다.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5211';
const port = Number(process.argv[3] ?? 9351);
const page = `${base}/_workspace/qa-probes/browser/fix-panel-focus.html`;
const profile = resolve('_workspace/tmp/chrome-qa-profile-fpf2');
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

// 값이 바뀌지 않는 select 조작: 마우스로 펼친 뒤 Esc로 닫음 / 같은 값을 다시 고름(change 없음) / select를 다시 눌러 닫음
{
  await open("frames=1&tool=eraser");
  const p = await ev(`__qa.center("select[name=onion-before]")`);
  await ev("__qa.clearLog()");
  await click(p);
  await sleep(100);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(100);
  const s1 = await snap();
  await press("KeyB");
  const s2 = await snap();
  results.push("INFO 펼친 뒤 Esc: " + JSON.stringify({ s1, s2, log: await ev("__qa.log.join(\" \")") }));
}
{
  await open("frames=1&tool=eraser");
  const p = await ev(`__qa.center("select[name=onion-before]")`);
  await ev("__qa.clearLog()");
  await click(p);
  await sleep(100);
  await click(p);
  await sleep(100);
  const s1 = await snap();
  const log1 = await ev("__qa.log.join(\" \")");
  await press("KeyB");
  const s2 = await snap();
  results.push("INFO 펼친 뒤 select를 다시 눌러 닫음: " + JSON.stringify({ s1, s2, log1 }));
}
const text = results.join('\n') + `\n== ${fails === 0 ? '모두 통과' : `실패 ${fails}건`}\n`;
writeFileSync(resolve('_workspace/qa-probes/browser/fix-panel-focus.nochange.result.txt'), text);
console.log(text);
ws.close();
chrome.kill();
process.exit(fails === 0 ? 0 : 1);
