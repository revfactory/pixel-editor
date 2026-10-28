// fix-preview-dpr 브라우저 확인 2(QA): 비정수 dpr에서 캡처의 전체 열 폭 목록과, 브라우저 확대처럼 CSS 창 폭과 dpr이 함께 바뀔 때 resize 처리.
// 사용: node _workspace/qa-probes/browser/fix-preview-dpr.detail.cdp.mjs <vite 주소> <디버깅 포트>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decode } from 'fast-png';

const base = process.argv[2] ?? 'http://localhost:5241';
const port = Number(process.argv[3] ?? 9362);
const profile = resolve('_workspace/tmp/chrome-qa-profile-fix-preview-dpr2');
mkdirSync(profile, { recursive: true });
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target = null;
for (let i = 0; i < 50 && target === null; i++) {
  await sleep(200);
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page') ?? null; } catch {}
}
if (target === null) { console.log('FAIL'); chrome.kill(); process.exit(2); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => { const id = nextId++; ws.send(JSON.stringify({ id, method, params })); return new Promise((r) => pending.set(id, r)); };
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
}
const metrics = (w, dsf) => send('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: dsf, mobile: false });
async function load(w, dsf) {
  await metrics(w, dsf);
  await send('Page.navigate', { url: `${base}/_workspace/qa-probes/browser/fix-preview-dpr.html` });
  for (let i = 0; i < 50; i++) { await sleep(100); try { if ((await ev('document.title')) === 'ready') break; } catch {} }
  await sleep(200);
}
/** 캔버스 가운데 줄에서 캔버스 바깥 여유 4화소를 포함한 전체 연속 구간 목록 */
async function columns(m, name) {
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(shot.result.data, 'base64');
  writeFileSync(resolve(`_workspace/tmp/${name}.png`), buf);
  const img = decode(buf);
  const ch = img.channels;
  const y = Math.floor((m.rectY + m.rectH / 2) * m.dpr);
  const x0 = Math.floor(m.rectX * m.dpr) - 3;
  const x1 = Math.ceil((m.rectX + m.rectW) * m.dpr) + 3;
  const runs = [];
  let cur = null, n = 0, start = x0;
  for (let x = x0; x <= x1; x++) {
    const i = (y * img.width + x) * ch;
    const r = img.data[i], g = img.data[i + 1];
    const k = r > 200 && g < 60 ? 'R' : g > 200 && r < 60 ? 'G' : '.';
    if (k === cur) n++;
    else { if (cur !== null) runs.push({ k: cur, n, x: start }); cur = k; n = 1; start = x; }
  }
  runs.push({ k: cur, n, x: start });
  const colored = runs.filter((r) => r.k !== '.');
  return { imgW: img.width, y, colorRuns: colored.length, widths: colored.map((r) => r.n).join(','), first: colored[0]?.x, lastEnd: colored.length ? colored.at(-1).x + colored.at(-1).n : null };
}
await send('Runtime.enable');
await send('Page.enable');
const out = { load: [], zoom: [] };
for (const dsf of [1.25, 1.5, 2.5]) {
  await load(1280, dsf);
  for (const scale of [2, 1, 4]) {
    await ev(`__qa.dispatch({ type: 'preview.set', patch: { scale: ${scale} } })`);
    await sleep(80);
    const m = await ev('__qa.measure()');
    out.load.push({ dsf, scale, styleW: m.styleW, rectX_dev: m.rectX * m.dpr, rectW_dev: m.rectW * m.dpr, ratioW: m.ratioW, cols: await columns(m, `fix-preview-dpr-${dsf}-${scale}x`) });
  }
}
// 브라우저 확대 125%·150%를 흉내: 창의 장치 화소 폭 1280은 그대로, CSS 폭이 1280/z로 줄고 dpr이 z가 된다
await load(1280, 1);
out.zoom.push({ step: 'zoom100', m: await ev('__qa.measure()') });
for (const z of [1.25, 1.5, 1]) {
  await metrics(Math.round(1280 / z), z);
  await sleep(300);
  const m = await ev('__qa.measure()');
  out.zoom.push({ step: `zoom${z * 100}`, innerW: await ev('innerWidth'), m, cols: await columns(m, `fix-preview-dpr-zoom${z * 100}`) });
}
writeFileSync(resolve('_workspace/qa-probes/browser/fix-preview-dpr.detail.result.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
ws.close(); chrome.kill(); process.exit(0);
