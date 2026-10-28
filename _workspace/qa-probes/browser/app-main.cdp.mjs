// QA 확인용(app-main 1회차): 조립된 앱의 (브라우저) 수용 기준을 개발 서버와 헤드리스 Chrome으로 직접 확인한다.
// 구현 담당의 스모크(_workspace/tmp/app-main-smoke/smoke.mjs)와 따로 작성했다. 소스 파일은 건드리지 않는다.
// 사용(프로젝트 루트): node _workspace/qa-probes/browser/app-main.cdp.mjs [vite 포트=5263] [디버깅 포트=9393]
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const port = Number(process.argv[2] ?? 5263);
const dbg = Number(process.argv[3] ?? 9393);
const base = `http://localhost:${port}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} :: ${JSON.stringify(detail)}`);
};

const vite = spawn('npx', ['--no-install', 'vite', '--port', String(port), '--strictPort'], { stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
  await sleep(150);
  try { if ((await fetch(base)).ok) break; } catch { /* 아직 */ }
}

const profile = resolve('_workspace/tmp/qa-app-main-profile');
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${dbg}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });

let target = null;
for (let i = 0; i < 60 && target === null; i++) {
  await sleep(200);
  try {
    const list = await (await fetch(`http://127.0.0.1:${dbg}/json`)).json();
    target = list.find((t) => t.type === 'page') ?? null;
  } catch { /* 아직 */ }
}
if (target === null) { console.log('FAIL chrome 시작'); chrome.kill(); vite.kill(); process.exit(2); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let nextId = 1;
const pending = new Map();
const errors = [];
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.exceptionThrown') errors.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(`console.error: ${JSON.stringify(msg.params.args.map((a) => a.value ?? a.description))}`);
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
  if (msg.method === 'Page.javascriptDialogOpening') errors.push(`native dialog: ${msg.params.type} ${msg.params.message}`);
});
const send = (method, params = {}) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((r) => pending.set(id, r));
};
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
}
async function mouse(type, p, buttons) {
  await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
}
async function clickAt(p) {
  await mouse('mouseMoved', p, 0);
  await mouse('mousePressed', p, 1);
  await mouse('mouseReleased', p, 0);
  await sleep(80);
}
async function drawPixel(x, y) {
  const p = await ev(`window.__pxe.pixelToClient(${x}, ${y})`);
  await clickAt(p);
}
async function centerOf(sel) {
  return ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
async function waitHook() {
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    if (await ev(`typeof window.__pxe === 'object'`).catch(() => false)) return true;
  }
  return false;
}
const lsGet = () => ev(`localStorage.getItem('pxe.autosave.v1')`);
const bannerInfo = () => ev(`(() => { const b = document.getElementById('pxe-banner'); const r = b.getBoundingClientRect(); return { hidden: b.hidden, h: r.height, text: b.textContent, buttons: [...b.querySelectorAll('button')].map((x) => ({ cls: x.className, action: x.getAttribute('data-action'), label: x.textContent })) }; })()`);
const modalCount = () => ev(`document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]').length`);
const canvasInfo = () => ev(`(() => { const c = document.getElementById('pxe-canvas'); const ctx = c.getContext('2d'); const r = c.getBoundingClientRect(); return { smoothing: ctx.imageSmoothingEnabled, rendering: c.style.imageRendering, w: c.width, h: c.height, cssW: r.width, cssH: r.height, dpr: devicePixelRatio, zoom: window.__pxe.summary().view.zoom }; })()`);

await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');

try {
  // ── A. 기록이 없는 첫 방문 ──
  await send('Page.navigate', { url: base });
  check('A0 __pxe 설치(typeof object)', await waitHook(), await ev(`typeof window.__pxe`));
  await sleep(300);
  const sum0 = await ev(`window.__pxe.summary()`);
  check('A1 32×32 문서', sum0.width === 32 && sum0.height === 32, { w: sum0.width, h: sum0.height, name: sum0.name });
  const layout = await ev(`(() => {
    const vis = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    const id = (x) => document.getElementById(x);
    const side = [...id('pxe-side').children].map((c) => c.getAttribute('aria-label') ?? c.className);
    return {
      menubar: vis(id('pxe-menubar')) && id('pxe-menubar').children.length > 0,
      toolbar: vis(id('pxe-toolbar')) && id('pxe-toolbar').children.length > 0,
      canvas: vis(id('pxe-canvas')),
      timeline: vis(id('pxe-timeline')) && id('pxe-timeline').children.length > 0,
      statusbar: vis(id('pxe-statusbar')) && id('pxe-statusbar').children.length > 0,
      sideOrder: side,
      sideVisible: [...id('pxe-side').children].map(vis),
      previewCanvas: vis(id('pxe-preview-canvas')),
    };
  })()`);
  check('A2 영역·패널이 모두 보임', layout.menubar && layout.toolbar && layout.canvas && layout.timeline && layout.statusbar && layout.sideVisible.every(Boolean) && layout.previewCanvas, layout);
  check('A2b 오른쪽 열 순서 색·팔레트·미리보기·레이어·효과', JSON.stringify(layout.sideOrder) === JSON.stringify(['색', '팔레트', '미리보기', '레이어', '효과']), layout.sideOrder);
  for (const [w, h] of [[1280, 800], [1440, 900]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const inView = await ev(`(() => { const side = document.getElementById('pxe-side'); const sr = side.getBoundingClientRect(); return { sideScroll: side.scrollHeight > side.clientHeight, panels: [...side.children].map((c) => { const r = c.getBoundingClientRect(); return [c.getAttribute('aria-label'), r.top < sr.bottom && r.bottom > sr.top]; }) }; })()`);
    check(`A2c ${w}×${h} 오른쪽 열 패널이 스크롤 없이 화면 안에 있는지(참고)`, true, inView);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await sleep(300);
  const b0 = await bannerInfo();
  check('A3 기록이 없으면 배너가 보이지 않음', b0.hidden && b0.h === 0 && (await lsGet()) === null, b0);
  const ci0 = await canvasInfo();
  check('A4 시작 시 imageSmoothingEnabled=false, pixelated, zoom 정수', ci0.smoothing === false && ci0.rendering === 'pixelated' && Number.isInteger(ci0.zoom), ci0);

  // 그리기 → 미리보기·상태 표시줄 갱신
  const prevBefore = await ev(`document.getElementById('pxe-preview-canvas').toDataURL()`);
  const statusBefore = await ev(`document.getElementById('pxe-statusbar').textContent`);
  await drawPixel(5, 5);
  await sleep(150);
  const prevAfter = await ev(`document.getElementById('pxe-preview-canvas').toDataURL()`);
  const statusAfter = await ev(`document.getElementById('pxe-statusbar').textContent`);
  const px55 = await ev(`window.__pxe.getPixel(5, 5)`);
  check('A5 그린 화소가 셀에 들어감', px55 === '#080808', px55);
  check('A6 그리면 미리보기 캔버스가 바뀜', prevBefore !== prevAfter, { len: [prevBefore.length, prevAfter.length] });
  check('A7 그리면 상태 표시줄이 바뀜', statusBefore !== statusAfter, { statusBefore, statusAfter });
  { const shot = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync('_workspace/qa-probes/browser/app-main.A.png', Buffer.from(shot.result.data, 'base64')); }
  check('A8 1초 전에는 기록 없음', (await lsGet()) === null, null);
  await sleep(1300);
  const recA = await lsGet();
  check('A9 기록 없음 상태에서 그리면 1초 뒤 기록이 생김', recA !== null, recA === null ? null : JSON.parse(recA).revision);

  // 창 크기 변경(DPR 1 → 900×600, DPR 2 → 1100×700, DPR 1.5 → 777×555)
  for (const [w, h, dpr] of [[900, 600, 1], [1100, 700, 2], [777, 555, 1.5]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
    await sleep(400);
    const ci = await canvasInfo();
    check(`A10 창 크기 ${w}×${h}@${dpr} 뒤 imageSmoothingEnabled=false, zoom 정수, 버퍼=CSS×DPR`,
      ci.smoothing === false && Number.isInteger(ci.zoom) && ci.w === Math.round(ci.cssW * ci.dpr) && ci.h === Math.round(ci.cssH * ci.dpr), ci);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await sleep(300);
  // 이후 단계용으로 획 두 개 더 그린다
  await drawPixel(6, 5);
  await drawPixel(7, 5);
  await sleep(1300);
  const recBefore = JSON.parse(await lsGet());
  const hashBefore = await ev(`window.__pxe.celHash()`);
  const sumBefore = await ev(`window.__pxe.summary()`);

  // ── B. 기록이 있는 상태로 새로 고침 → 배너 ──
  await send('Page.reload', { ignoreCache: false });
  await sleep(200);
  check('B0 새로 고침 뒤 __pxe', await waitHook(), null);
  await sleep(300);
  const v0 = await lsGet();
  const b1 = await bannerInfo();
  check('B1 복원 배너가 보임(모달 아님)', !b1.hidden && b1.h > 0 && (await modalCount()) === 0, { b1, modals: await modalCount() });
  check('B2 배너 문구에 "복원하거나 버리기 전에는 자동 저장하지 않습니다"', b1.text.includes('복원하거나 버리기 전에는 자동 저장하지 않습니다'), b1.text);
  check('B3 버튼 pxe-btn·data-action', JSON.stringify(b1.buttons.map((x) => [x.cls, x.action])) === JSON.stringify([['pxe-btn', 'autosave.restore'], ['pxe-btn', 'autosave.discard']]), b1.buttons);
  { const shot = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync('_workspace/qa-probes/browser/app-main.B.png', Buffer.from(shot.result.data, 'base64')); }
  const ciB = await canvasInfo();
  check('B4 배너가 있는 시작에서도 zoom 정수·smoothing false', ciB.smoothing === false && Number.isInteger(ciB.zoom), ciB);
  await drawPixel(10, 10);
  await drawPixel(11, 10);
  const drawnDuringBanner = await ev(`window.__pxe.getPixel(10, 10)`);
  await sleep(2100);
  const v1 = await lsGet();
  check('B5 배너 중 그리고 2초 뒤에도 기록이 새로 고침 직후와 같음', v0 === v1 && drawnDuringBanner === '#080808', { same: v0 === v1, drawnDuringBanner });

  // [복원]
  await clickAt(await centerOf('[data-action="autosave.restore"]'));
  await sleep(400);
  const b2 = await bannerInfo();
  const hashAfterRestore = await ev(`window.__pxe.celHash()`);
  const sumR = await ev(`window.__pxe.summary()`);
  const dirtyMark = await ev(`(() => { const d = document.querySelector('.pxe-menu-dirty'); const r = d.getBoundingClientRect(); return { text: d.textContent, w: r.width }; })()`);
  const nameText = await ev(`document.querySelector('.pxe-menu-doc').textContent`);
  check('B6 [복원] 뒤 저장된 문서로 바뀜', hashAfterRestore === hashBefore && sumR.name === sumBefore.name && (await ev(`window.__pxe.getPixel(10, 10)`)) === '#00000000', { hashAfterRestore, hashBefore });
  check('B7 [복원] 뒤 배너가 사라짐', b2.hidden && b2.h === 0, b2);
  check('B8 메뉴 막대 문서 이름 옆 "*"', dirtyMark.text === '*' && dirtyMark.w > 0 && sumR.dirty === true, { dirtyMark, nameText });
  check('B8b 복원 뒤 모달 없음', (await modalCount()) === 0, null);
  const ciR = await canvasInfo();
  check('B8c 복원(문서 교체) 뒤 zoom 정수·smoothing false', ciR.smoothing === false && Number.isInteger(ciR.zoom), ciR);
  await drawPixel(12, 12);
  await sleep(1300);
  const recR = JSON.parse(await lsGet());
  const recV0 = JSON.parse(v0);
  check('B9 복원 뒤 그리면 1초 뒤 기록이 새로 써짐(revision·savedAt)', recR.revision !== recV0.revision && recR.savedAt !== recV0.savedAt, { old: [recV0.revision, recV0.savedAt], now: [recR.revision, recR.savedAt] });

  // ── C. 새로 고침 → [버리기] ──
  await send('Page.reload', { ignoreCache: false });
  await sleep(200);
  await waitHook();
  await sleep(300);
  const b3 = await bannerInfo();
  check('C0 다시 배너', !b3.hidden, b3.text);
  await clickAt(await centerOf('[data-action="autosave.discard"]'));
  await sleep(300);
  const b4 = await bannerInfo();
  check('C1 [버리기] 뒤 기록이 지워지고 배너가 사라짐', (await lsGet()) === null && b4.hidden && b4.h === 0, b4);
  await drawPixel(2, 2);
  await sleep(500);
  const early = await lsGet();
  await sleep(800);
  const late = await lsGet();
  check('C2 [버리기] 뒤 그리면 1초 뒤 새 기록', early === null && late !== null, { early: early === null ? null : 'set', late: late === null ? null : JSON.parse(late).revision });

  check('Z 콘솔 오류 없음', errors.length === 0, errors);
} catch (err) {
  check('예외', false, String(err?.stack ?? err));
} finally {
  ws.close();
  chrome.kill();
  vite.kill();
}
const failed = results.filter((r) => !r.ok);
console.log(`== ${results.length - failed.length}/${results.length} PASS`);
process.exit(failed.length === 0 ? 0 : 1);
