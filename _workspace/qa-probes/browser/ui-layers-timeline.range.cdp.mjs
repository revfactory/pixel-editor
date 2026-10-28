// ui-layers-timeline 브라우저 확인 드라이버(QA).
// 사용: node _workspace/qa-probes/browser/ui-layers-timeline.cdp.mjs <vite 주소> <디버깅 포트>
// Chrome 헤드리스를 원격 디버깅으로 띄우고 CDP Input 도메인으로 실제 마우스·키 입력(trusted 이벤트)을 보낸다.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5199';
const port = Number(process.argv[3] ?? 9339);
const url = `${base}/_workspace/qa-probes/browser/ui-layers-timeline.html`;
const profile = resolve('_workspace/tmp/chrome-qa-profile-ult3');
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
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  KeyB: { key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66, text: 'b' },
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



// 불투명도 슬라이더를 마우스로 놓은 뒤 → 키(계약 DEFAULT_KEYMAP: 다음 프레임)를 누르면 무엇이 바뀌는가
await send('Page.navigate', { url });
for (let i = 0; i < 50; i++) { await sleep(200); if (await ev(`document.getElementById('out')?.textContent === 'ready'`).catch(() => false)) break; }
const r = await ev(`(() => { const e = document.querySelector('.pxe-layer-opacity-range').getBoundingClientRect(); return { x: e.left + e.width * 0.5, y: e.top + e.height / 2 }; })()`);
await click(r);
let s = await snap();
const out = [`슬라이더 클릭 뒤: opacity=${s.layers[0].opacity}, undoDepth=${s.undoDepth}, focus=${s.focus}`];
await press('ArrowRight');
await press('ArrowRight');
s = await snap();
out.push(`ArrowRight 2번 뒤: opacity=${s.layers[0].opacity}, undoDepth=${s.undoDepth}, focus=${s.focus}, windowKeys=${await ev('__qa.windowKeys.join()')}`);
console.log(out.join('\n'));
ws.close();
chrome.kill();
process.exit(0);
