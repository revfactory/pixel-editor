// fix-dialogs-enter-phaser 브라우저 확인 드라이버(QA).
// 사용: node _workspace/qa-probes/browser/fix-dialogs-enter.cdp.mjs <vite 주소> <디버깅 포트>
// 헤드리스 Chrome에 CDP로 접속해 실제 키 입력(Input.dispatchKeyEvent, trusted)으로 Enter를 누른다.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5241';
const port = Number(process.argv[3] ?? 9361);
const profile = resolve('_workspace/tmp/chrome-qa-profile-fix-dialogs-enter');
mkdirSync(profile, { recursive: true });

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--window-size=1280,800', 'about:blank',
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
const consoleErrors = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push(JSON.stringify(msg.params.exceptionDetails).slice(0, 400));
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') consoleErrors.push(JSON.stringify(msg.params.args).slice(0, 400));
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
async function pressEnter() {
  const common = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...common, text: '\r', unmodifiedText: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
  await sleep(80);
}

await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url: `${base}/_workspace/qa-probes/browser/fix-dialogs-enter.html` });
for (let i = 0; i < 60; i++) {
  await sleep(100);
  try { if ((await ev('document.title')) === 'ready') break; } catch { /* 로딩 중 */ }
}
await sleep(150);

const out = {};

// 1) PNG 내보내기: 연 직후 첫 초점 그대로 Enter
await ev('__qa.reset()');
await ev(`__qa.start('file.exportPng')`);
await sleep(80);
out.pngOpened = await ev('__qa.state()');
await pressEnter();
out.pngAfterEnter = await ev('__qa.state()');

// 2) 시트 내보내기: 연 직후 바로 Enter
await ev('__qa.reset()');
await ev(`__qa.start('file.exportSheet')`);
await sleep(80);
out.sheetOpened = await ev('__qa.state()');
await pressEnter();
out.sheetAfterEnter = await ev('__qa.state()');

// 3) PNG 내보내기 대화상자에서 취소 버튼에 초점을 두고 Enter
await ev('__qa.reset()');
await ev(`__qa.start('file.exportPng')`);
await sleep(80);
out.cancelFocused = await ev('__qa.focusCancel()');
out.cancelOpened = await ev('__qa.state()');
await pressEnter();
out.cancelAfterEnter = await ev('__qa.state()');

// 4) 시트 대화상자에서 취소 버튼 Enter
await ev('__qa.reset()');
await ev(`__qa.start('file.exportSheet')`);
await sleep(80);
out.sheetCancelFocused = await ev('__qa.focusCancel()');
await pressEnter();
out.sheetCancelAfterEnter = await ev('__qa.state()');

// 5) 대화상자가 닫힌 상태의 Enter는 단축키(재생)로 간다(대조군)
await ev('__qa.reset()');
await ev(`document.body.focus()`);
await pressEnter();
out.noDialogEnter = await ev('__qa.state()');

out.consoleErrors = consoleErrors;
console.log(JSON.stringify(out, null, 2));
ws.close();
chrome.kill();
process.exit(0);
