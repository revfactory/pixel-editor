// ui-shell 브라우저 확인 드라이버(QA).
// 사용: node _workspace/qa-probes/browser/ui-shell.cdp.mjs <vite 주소> <디버깅 포트>
// 헤드리스 Chrome에 CDP로 접속해 창 크기를 바꾸고, 실제 마우스 입력(trusted 이벤트)으로 버튼을 누른다.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5233';
const port = Number(process.argv[3] ?? 9353);
const profile = resolve('_workspace/tmp/chrome-qa-profile-ui-shell');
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
async function click(p) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(30);
}
async function center(sel) {
  return ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
}
async function load(w, h, query) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${base}/_workspace/qa-probes/browser/ui-shell.html${query}` });
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    try { if ((await ev('document.title')) === 'ready') break; } catch { /* 로딩 중 */ }
  }
  await sleep(200);
}

await send('Runtime.enable');
await send('Page.enable');
const out = {};

// 1) 1280×800, 실제 패널 전부, 배너 숨김
await load(1280, 800, '?real=1');
out.m1280 = await ev('__qa.measure()');
// 2) 1280×800, 배너 표시
await load(1280, 800, '?real=1&banner=1');
out.m1280banner = await ev('__qa.measure()');
// 3) 1024×700
await load(1024, 700, '?real=1&banner=1');
out.m1024banner = await ev('__qa.measure()');

// 4) 1280×800에서 도구 버튼을 실제 마우스로 누른다
await load(1280, 800, '?real=1');
out.toolInitial = await ev('__qa.toolState()');
out.tools = [];
const toolIds = await ev(`[...document.querySelectorAll('[data-tool]')].map((e) => e.getAttribute('data-tool'))`);
out.toolIds = toolIds;
for (const t of [...toolIds].reverse()) {
  const p = await center(`[data-tool="${t}"]`);
  await click(p);
  out.tools.push({ clicked: t, ...(await ev('__qa.toolState()')) });
}

// 5) 메뉴 막대: data-action 목록과 실행 취소 상태
out.dataActions = await ev(`[...document.querySelectorAll('#pxe-menubar [data-action]')].map((e) => e.getAttribute('data-action'))`);
out.undoInitial = await ev('__qa.undoState()');
await click(await center('[data-action="edit.undo"]'));
out.logAfterDisabledUndoClick = await ev('__qa.log.slice()');
// 레이어 추가(레이어 패널 버튼이 아니라 dispatch로)로 히스토리를 하나 만든다
await ev(`__qa.dispatch({ type: 'layer.add' })`);
out.undoAfterLayerAdd = await ev('__qa.undoState()');
await click(await center('[data-action="edit.undo"]'));
out.undoAfterClickUndo = await ev('__qa.undoState()');
await click(await center('[data-action="edit.redo"]'));
out.undoAfterClickRedo = await ev('__qa.undoState()');
// 줌 버튼
await click(await center('[data-action="view.zoomIn"]'));
out.zoomAfterIn = await ev(`({ zoom: __qa.store.getState().view.zoom, label: document.querySelector('.pxe-menu-zoom').textContent, status: document.querySelector('.pxe-status-zoom').textContent })`);
// 격자 버튼
await click(await center('[data-action="view.toggleGrid"]'));
out.gridAfterClick = await ev(`({ showGrid: __qa.store.getState().view.showGrid, pressed: document.querySelector('[data-action="view.toggleGrid"]').getAttribute('aria-pressed') })`);
out.dirtyName = await ev(`document.querySelector('.pxe-menu-doc').textContent`);

// 6) 상태 표시줄: 실제 hover·선택·알림
await ev(`__qa.dispatch({ type: 'hover.set', point: { x: 12, y: 7 } })`);
await ev(`__qa.dispatch({ type: 'selection.set', rect: { x: 0, y: 0, w: 10, h: 8 } })`);
await ev(`__qa.dispatch({ type: 'frame.add' })`);
await ev(`__qa.dispatch({ type: 'notice.show', level: 'warn', text: '외곽선 3화소가 캔버스 밖으로 잘렸습니다' })`);
out.status = await ev(`({ segs: [...document.querySelectorAll('.pxe-status-seg')].map((e) => ({ t: e.textContent, w: Math.round(e.getBoundingClientRect().width) })), noticeColor: getComputedStyle(document.querySelector('.pxe-status-notice')).color })`);
await ev(`__qa.dispatch({ type: 'notice.show', level: 'error', text: '열 수 없는 파일입니다' })`);
out.errorColor = await ev(`getComputedStyle(document.querySelector('.pxe-status-notice')).color`);

// 7) 옵션 버튼(브러시 크기 3)
await click(await center('[data-tool="pen"]'));
await click(await center('[data-option="brushSize"] [data-value="3"]'));
out.brushAfter = await ev(`({ size: __qa.store.getState().toolOptions.brushSize, pressed: document.querySelector('[data-option="brushSize"] [data-value="3"]').getAttribute('aria-pressed') })`);

// 8) 공통 클래스 계산 스타일
out.classStyles = await ev(`(() => {
  const mk = (cls, tag = 'div') => { const e = document.createElement(tag); e.className = cls; document.body.append(e); const s = getComputedStyle(e); const r = { cls, border: s.borderTopColor, bg: s.backgroundColor, bgImg: s.backgroundImage.slice(0, 40), color: s.color }; e.remove(); return r; };
  return [mk('pxe-panel'), mk('pxe-btn', 'button'), mk('pxe-btn is-active', 'button'), mk('pxe-input is-invalid', 'input'), mk('pxe-checker'), mk('pxe-warning')];
})()`);

out.consoleErrors = consoleErrors;
writeFileSync(resolve('_workspace/tmp/ui-shell-qa-cdp.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out));
ws.close();
chrome.kill();
process.exit(0);
