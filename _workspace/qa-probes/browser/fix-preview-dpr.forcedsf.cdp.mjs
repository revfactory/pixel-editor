// fix-preview-dpr 브라우저 확인 3(QA): CDP 화면 흉내 대신 Chrome을 --force-device-scale-factor로 띄워
// 실제 고배율 화면처럼 레이아웃을 장치 화소로 하게 한 뒤 열 폭을 잰다.
// 사용: node _workspace/qa-probes/browser/fix-preview-dpr.forcedsf.cdp.mjs <vite 주소> <디버깅 포트> <dsf>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decode } from 'fast-png';

const base = process.argv[2] ?? 'http://localhost:5241';
const port = Number(process.argv[3] ?? 9363);
const dsf = Number(process.argv[4] ?? 1.25);
const profile = resolve(`_workspace/tmp/chrome-qa-profile-fix-preview-dpr-f${dsf}`);
mkdirSync(profile, { recursive: true });
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--force-device-scale-factor=${dsf}`,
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
async function columns(m, name) {
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const buf = Buffer.from(shot.result.data, 'base64');
  writeFileSync(resolve(`_workspace/tmp/${name}.png`), buf);
  const img = decode(buf);
  const ch = img.channels;
  const k = img.width / (await ev('innerWidth'));
  const y = Math.floor((m.rectY + m.rectH / 2) * k);
  const x0 = Math.floor(m.rectX * k) - 3;
  const x1 = Math.ceil((m.rectX + m.rectW) * k) + 3;
  const runs = [];
  let cur = null, n = 0, start = x0;
  for (let x = x0; x <= x1; x++) {
    const i = (y * img.width + x) * ch;
    const r = img.data[i], g = img.data[i + 1];
    const c = r > 200 && g < 60 ? 'R' : g > 200 && r < 60 ? 'G' : '.';
    if (c === cur) n++;
    else { if (cur !== null) runs.push({ c: cur, n, x: start }); cur = c; n = 1; start = x; }
  }
  runs.push({ c: cur, n, x: start });
  const colored = runs.filter((r) => r.c !== '.');
  return { imgW: img.width, shotScale: k, colorRuns: colored.length, widths: colored.map((r) => r.n).join(',') };
}
await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url: `${base}/_workspace/qa-probes/browser/fix-preview-dpr.html` });
for (let i = 0; i < 50; i++) { await sleep(100); try { if ((await ev('document.title')) === 'ready') break; } catch {} }
await sleep(200);
const out = { dsf, rows: [] };
for (const scale of [2, 1, 4]) {
  await ev(`__qa.dispatch({ type: 'preview.set', patch: { scale: ${scale} } })`);
  await sleep(80);
  const m = await ev('__qa.measure()');
  out.rows.push({ scale, dpr: m.dpr, styleW: m.styleW, rectW: m.rectW, ratioW: m.ratioW, ratioH: m.ratioH, cols: await columns(m, `fix-preview-dpr-force${dsf}-${scale}x`) });
}
writeFileSync(resolve(`_workspace/qa-probes/browser/fix-preview-dpr.force${dsf}.result.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out));
ws.close(); chrome.kill(); process.exit(0);
