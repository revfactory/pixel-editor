// ui-color-palette 브라우저 확인 드라이버(QA). Vite가 떠 있는 상태에서 headless Chrome을 CDP로 조작해
// 실제(trusted) 마우스·키 입력으로 수용 기준을 확인한다.
// 사용: node ui-color-palette.cdp.mjs <vite-origin> <chrome-profile-dir> <screenshot-path>
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [origin, profile, shotPath] = process.argv.slice(2);
const PORT = 9337;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run',
  '--no-default-browser-check', '--window-size=1280,900', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets = null;
for (let i = 0; i < 50 && targets === null; i++) {
  await sleep(200);
  try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { targets = null; }
}
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
};
const waitFor = async (expr) => { for (let i = 0; i < 100; i++) { if (await evaluate(expr)) return true; await sleep(100); } return false; };
const mouse = async (x, y, button = 'left') => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1, buttons: button === 'left' ? 1 : 2 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
};
const key = async (k, code, vk, text) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
};

const out = {};
try {
  await send('Page.enable');
  await send('Runtime.enable');
  // 1) 합성 이벤트 시나리오
  await send('Page.navigate', { url: `${origin}/_workspace/qa-probes/browser/ui-color-palette.html?auto=1` });
  out.autoReady = await waitFor('window.__qa && window.__qa.done === true || document.getElementById("out")?.textContent.startsWith("ERROR")');
  out.auto = await evaluate('window.__qa ?? document.getElementById("out").textContent');

  // 2) 실제 입력 시나리오
  await send('Page.navigate', { url: `${origin}/_workspace/qa-probes/browser/ui-color-palette.html` });
  out.trustedReady = await waitFor('!!window.__qaApi');
  const t = {};
  const inputRect = await evaluate('__qaApi.rect(\'[data-action="color.setPrimary"]\')');
  await mouse(inputRect.x, inputRect.y);
  await evaluate('document.activeElement.select(), true');
  await send('Input.insertText', { text: '#08F8F8' });
  await key('Enter', 'Enter', 13, '\r');
  t.enter = await evaluate('({ primary: __qaApi.primaryHex(), input: __qaApi.primaryInputState() })');
  await evaluate('document.activeElement.select(), true');
  await send('Input.insertText', { text: 'zz' });
  await key('Enter', 'Enter', 13, '\r');
  t.zz = await evaluate('({ primary: __qaApi.primaryHex(), input: __qaApi.primaryInputState() })');
  await key('Escape', 'Escape', 27);
  t.esc = await evaluate('({ primary: __qaApi.primaryHex(), input: __qaApi.primaryInputState(), focused: document.activeElement.tagName })');

  const sw2 = await evaluate('__qaApi.rect(".pxe-palette-grid [data-index]", 2)');
  await mouse(sw2.x, sw2.y, 'left');
  t.left2 = await evaluate('({ primary: __qaApi.primaryHex(), selected: __qaApi.selectedIndex(), focused: document.activeElement.tagName })');
  const sw1 = await evaluate('__qaApi.rect(".pxe-palette-grid [data-index]", 1)');
  await mouse(sw1.x, sw1.y, 'right');
  await sleep(50);
  t.right1 = await evaluate('({ secondary: __qaApi.secondaryHex(), primary: __qaApi.primaryHex(), ctx: __qaApi.ctxEvents.slice() })');
  t.swatchSize = [sw1.w, sw1.h];

  const clickBtn = async (text) => { const r = await evaluate(`__qaApi.buttonRect(${JSON.stringify(text)})`); await mouse(r.x, r.y); return r.disabled; };
  // 추가(주 색 #f8f8f8은 이미 2번에 있음 → 주 색을 바꾸고 추가)
  await mouse(inputRect.x, inputRect.y);
  await evaluate('document.activeElement.select(), true');
  await send('Input.insertText', { text: '#c808f8' });
  await key('Enter', 'Enter', 13, '\r');
  t.addDisabled = await clickBtn('주 색 추가');
  t.add = await evaluate('({ palette: __qaApi.hexes(), count: __qaApi.swatchCount(), selected: __qaApi.selectedIndex() })');
  await evaluate('__qaApi.undo(), true');
  t.addUndo = await evaluate('({ palette: __qaApi.hexes(), count: __qaApi.swatchCount(), selected: __qaApi.selectedIndex() })');
  await mouse(sw1.x, sw1.y, 'left');
  await clickBtn('삭제');
  t.remove = await evaluate('({ palette: __qaApi.hexes(), count: __qaApi.swatchCount(), selected: __qaApi.selectedIndex() })');
  await evaluate('__qaApi.undo(), true');
  t.removeUndo = await evaluate('({ palette: __qaApi.hexes(), count: __qaApi.swatchCount() })');
  await mouse(sw2.x, sw2.y, 'left');
  await clickBtn('←');
  t.left = await evaluate('({ palette: __qaApi.hexes(), selected: __qaApi.selectedIndex() })');
  await evaluate('__qaApi.undo(), true');
  t.leftUndo = await evaluate('({ palette: __qaApi.hexes(), count: __qaApi.swatchCount() })');
  const sw0 = await evaluate('__qaApi.rect(".pxe-palette-grid [data-index]", 0)');
  await mouse(sw0.x, sw0.y, 'left');
  await clickBtn('→');
  t.right = await evaluate('({ palette: __qaApi.hexes(), selected: __qaApi.selectedIndex() })');
  await evaluate('__qaApi.undo(), true');
  t.rightUndo = await evaluate('({ palette: __qaApi.hexes(), count: __qaApi.swatchCount() })');
  // 견본 클릭 뒤 Space를 눌렀다 떼도 주 색이 다시 바뀌지 않는가(초점 정리)
  await mouse(sw1.x, sw1.y, 'left');
  t.afterClickFocus = await evaluate('document.activeElement.tagName + "." + document.activeElement.className');
  // blur 확정: 보조 색 입력칸에 쓰고 다른 곳(패널 제목)을 클릭
  const secRect = await evaluate('__qaApi.rect(\'[data-action="color.setSecondary"]\')');
  await mouse(secRect.x, secRect.y);
  await evaluate('document.activeElement.select(), true');
  await send('Input.insertText', { text: '#F8D808' });
  const titleRect = await evaluate('__qaApi.rect(".pxe-color-panel .pxe-panel-title")');
  await mouse(titleRect.x, titleRect.y);
  t.secondaryBlur = await evaluate('({ secondary: __qaApi.secondaryHex(), focused: document.activeElement.tagName, value: document.querySelector(\'[data-action="color.setSecondary"]\').value })');
  // 잘못된 값으로 blur
  await mouse(secRect.x, secRect.y);
  await evaluate('document.activeElement.select(), true');
  await send('Input.insertText', { text: 'nothex' });
  await mouse(titleRect.x, titleRect.y);
  t.secondaryBlurInvalid = await evaluate('({ secondary: __qaApi.secondaryHex(), invalid: document.querySelector(\'[data-action="color.setSecondary"]\').getAttribute("aria-invalid") })');
  // 오른쪽 클릭 뒤 초점이 견본에 남는가, 그 상태에서 Space를 눌렀다 떼면 주 색이 바뀌는가
  const sw0b = await evaluate('__qaApi.rect(".pxe-palette-grid [data-index]", 0)');
  const primaryBeforeRight = await evaluate('__qaApi.primaryHex()');
  await mouse(sw0b.x, sw0b.y, 'right');
  t.afterRightFocus = await evaluate('document.activeElement.tagName + "." + document.activeElement.className + "#" + (document.activeElement.getAttribute("data-index") ?? "")');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  t.afterRightSpace = await evaluate(`({ before: ${JSON.stringify(primaryBeforeRight)}, primary: __qaApi.primaryHex(), secondary: __qaApi.secondaryHex() })`);
  t.log = await evaluate('__qaApi.log.slice()');
  // Space keydown을 막는 경우(ui-input 명세): 같은 동작을 반복
  await send('Page.navigate', { url: `${origin}/_workspace/qa-probes/browser/ui-color-palette.html?spaceguard=1` });
  await waitFor('!!window.__qaApi');
  const g0 = await evaluate('__qaApi.rect(".pxe-palette-grid [data-index]", 0)');
  const g2 = await evaluate('__qaApi.rect(".pxe-palette-grid [data-index]", 2)');
  await mouse(g2.x, g2.y, 'left');
  const gBefore = await evaluate('__qaApi.primaryHex()');
  await mouse(g0.x, g0.y, 'right');
  const gFocus = await evaluate('document.activeElement.getAttribute("data-index")');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  t.guarded = await evaluate(`({ focus: ${JSON.stringify(gFocus)}, before: ${JSON.stringify(gBefore)}, primary: __qaApi.primaryHex(), log: __qaApi.log.slice() })`);
  out.trusted = t;
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1280, height: 900, scale: 1 } });
  if (shot.result?.data) writeFileSync(shotPath, Buffer.from(shot.result.data, 'base64'));
} catch (e) {
  out.error = String(e?.stack ?? e);
} finally {
  console.log(JSON.stringify(out, null, 1));
  ws.close();
  chrome.kill();
}
