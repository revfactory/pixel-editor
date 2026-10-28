// fix-preview-dpr 브라우저 확인 드라이버(QA).
// 사용: node _workspace/qa-probes/browser/fix-preview-dpr.cdp.mjs <vite 주소> <디버깅 포트>
// 헤드리스 Chrome에 CDP로 접속해 deviceScaleFactor(브라우저 확대·화면 배율과 같은 devicePixelRatio)를 바꾸며
// 미리보기 캔버스의 getBoundingClientRect().width × dpr ÷ canvas.width와, 화면 캡처에서 문서 화소 열의 장치 화소 폭을 잰다.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decode } from 'fast-png';

const base = process.argv[2] ?? 'http://localhost:5241';
const port = Number(process.argv[3] ?? 9361);
const profile = resolve('_workspace/tmp/chrome-qa-profile-fix-preview-dpr');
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
async function setDsf(dsf) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: dsf, mobile: false });
}
async function load(dsf) {
  await setDsf(dsf);
  await send('Page.navigate', { url: `${base}/_workspace/qa-probes/browser/fix-preview-dpr.html` });
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    try { if ((await ev('document.title')) === 'ready') break; } catch { /* 로딩 중 */ }
  }
  await sleep(200);
}

/** 화면 캡처에서 캔버스 세로 가운데 줄의 빨강·초록 연속 구간 폭(장치 화소)을 센다 */
async function runWidths(m) {
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const img = decode(Buffer.from(shot.result.data, 'base64'));
  const ch = img.channels;
  const dpr = m.dpr;
  const y = Math.floor((m.rectY + m.rectH / 2) * dpr);
  const x0 = Math.ceil(m.rectX * dpr) + 1;
  const x1 = Math.floor((m.rectX + m.rectW) * dpr) - 1;
  const kinds = [];
  for (let x = x0; x <= x1; x++) {
    const i = (y * img.width + x) * ch;
    const r = img.data[i], g = img.data[i + 1];
    kinds.push(r > 200 && g < 60 ? 'R' : g > 200 && r < 60 ? 'G' : '?');
  }
  const runs = [];
  let cur = kinds[0], n = 0;
  for (const k of kinds) {
    if (k === cur) n++;
    else { runs.push(`${cur}${n}`); cur = k; n = 1; }
  }
  runs.push(`${cur}${n}`);
  // 양 끝 구간은 잘렸을 수 있어 빼고 센다
  const inner = runs.slice(1, -1).map((s) => ({ k: s[0], n: Number(s.slice(1)) }));
  const widths = [...new Set(inner.map((r) => r.n))].sort((a, b) => a - b);
  return { imgW: img.width, y, widths, unknown: inner.filter((r) => r.k === '?').length, sample: runs.slice(0, 12).join(' ') };
}

await send('Runtime.enable');
await send('Page.enable');
const out = { load: [], live: [], hex: {} };

// 1) 페이지를 각 dpr로 새로 연다(배율 2 기본, 4x도)
for (const dsf of [1, 2, 1.25, 1.5, 1.75, 2.5, 3]) {
  await load(dsf);
  const m2 = await ev('__qa.measure()');
  const w2 = await runWidths(m2);
  await ev(`__qa.dispatch({ type: 'preview.set', patch: { scale: 1 } })`);
  await sleep(50);
  const m1 = await ev('__qa.measure()');
  const w1 = await runWidths(m1);
  out.load.push({ dsf, scale2: { ...m2, runs: w2 }, scale1: { ...m1, runs: w1 } });
}

// 2) 열어 둔 채 dpr을 바꾼다(브라우저 확대 125%·150%, 다시 100%). resize가 오고 CSS 크기가 다시 계산되는지
await load(1);
out.live.push({ step: 'start dsf1', m: await ev('__qa.measure()') });
for (const dsf of [1.25, 1.5, 1]) {
  await setDsf(dsf);
  await sleep(300);
  const m = await ev('__qa.measure()');
  out.live.push({ step: `dsf→${dsf}`, m, runs: await runWidths(m) });
}

// 3) 효과 패널 외곽선 색 입력칸: 저장된 값과 같은 색을 대문자로 넣고 Enter
await load(1);
await ev(`__qa.dispatch({ type: 'effects.set', patch: { outline: { ...__qa.store.getState().effects.outline, color: { r: 8, g: 248, b: 248, a: 255 } } } })`);
await ev(`(() => { window.__qaEffects = 0; __qa.store.subscribe((c) => { if (c.keys.has('effects')) window.__qaEffects++; }); })()`);
out.hex.before = await ev(`document.querySelector('input[name="outline-color"]').value`);
await ev(`(() => { const i = document.querySelector('input[name="outline-color"]'); i.focus(); i.select(); })()`);
await send('Input.insertText', { text: '#08F8F8' });
out.hex.typed = await ev(`document.querySelector('input[name="outline-color"]').value`);
await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await send('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await sleep(50);
out.hex.after = await ev(`document.querySelector('input[name="outline-color"]').value`);
out.hex.effectsNotices = await ev('window.__qaEffects');
out.hex.invalid = await ev(`document.querySelector('input[name="outline-color"]').classList.contains('is-invalid')`);
// 미리보기 배경 칸
await ev(`__qa.dispatch({ type: 'preview.set', patch: { background: { kind: 'color', color: { r: 255, g: 255, b: 255, a: 255 } } } })`);
await ev(`(() => { const i = document.querySelector('input[name="preview-background"]'); i.focus(); i.select(); })()`);
await send('Input.insertText', { text: '#FFF' });
await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await send('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await sleep(50);
out.hex.previewBgAfter = await ev(`document.querySelector('input[name="preview-background"]').value`);

out.consoleErrors = consoleErrors;
mkdirSync(resolve('_workspace/tmp'), { recursive: true });
writeFileSync(resolve('_workspace/qa-probes/browser/fix-preview-dpr.result.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
ws.close();
chrome.kill();
process.exit(0);
