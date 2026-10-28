// ui-input 브라우저 확인 드라이버(QA).
// 사용: node _workspace/qa-probes/browser/ui-input.cdp.mjs <vite 주소> <디버깅 포트> <deviceScaleFactor>
// Chrome 헤드리스를 원격 디버깅으로 띄우고 CDP Input 도메인으로 실제 마우스·키·휠 입력(trusted 이벤트)을 보낸다.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:5213';
const port = Number(process.argv[3] ?? 9353);
const dpr = Number(process.argv[4] ?? 2);
const url = `${base}/_workspace/qa-probes/browser/ui-input.html`;
const profile = resolve(`_workspace/tmp/chrome-qa-profile-ui-input-${port}`);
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
const ALT = 1, CTRL = 2, META = 4, SHIFT = 8;
async function mouse(type, p, o = {}) {
  await send('Input.dispatchMouseEvent', {
    type, x: p.x, y: p.y, button: o.button ?? 'none', buttons: o.buttons ?? 0, clickCount: o.clickCount ?? 0, modifiers: o.modifiers ?? 0,
  });
}
async function click(p, o = {}) {
  const button = o.button ?? 'left';
  const buttons = button === 'right' ? 2 : 1;
  await mouse('mouseMoved', p, { modifiers: o.modifiers });
  await mouse('mousePressed', p, { button, buttons, clickCount: 1, modifiers: o.modifiers });
  await mouse('mouseReleased', p, { button, buttons: 0, clickCount: 1, modifiers: o.modifiers });
  await sleep(30);
}
async function key(type, k, modifiers = 0) {
  await send('Input.dispatchKeyEvent', { type, modifiers, ...k });
}
async function tap(k, modifiers = 0) {
  await key(k.text !== undefined ? 'keyDown' : 'rawKeyDown', k, modifiers);
  await key('keyUp', { key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode }, modifiers);
  await sleep(30);
}
const K = {
  b: { key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66, text: 'b' },
  bKo: { key: 'ㅠ', code: 'KeyB', windowsVirtualKeyCode: 66, text: 'ㅠ' },
  space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  esc: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  altN: { key: '˜', code: 'KeyN', windowsVirtualKeyCode: 78, text: '˜' },
  alt: { key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 },
  ctrlZ: { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 },
};
const snap = () => ev('__qa.snap()');
const p2c = (x, y) => ev(`__qa.pixelToClient(${x}, ${y})`);
const reset = () => ev('__qa.reset()');

const results = [];
let fails = 0;
function check(name, ok, detail) {
  if (!ok) fails++;
  results.push(`${ok ? 'PASS' : 'FAIL'} [dpr ${dpr}] ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: dpr, mobile: false });
await send('Page.navigate', { url });
for (let i = 0; i < 50; i++) {
  await sleep(200);
  const t = await ev('document.title').catch(() => null);
  if (t === 'ready') break;
}
const m = await ev('__qa.metrics()');
results.push(`INFO metrics ${JSON.stringify(m)} devicePixelRatio=${await ev('devicePixelRatio')}`);

// ── 텍스트 입력칸에서 b ──
await reset();
await ev(`__qa.apply({ type: 'tool.select', tool: 'rect' })`);
await click({ x: 540, y: 70 }); // #ti
await tap(K.b);
let s = await snap();
check("텍스트 입력칸에 'b'를 입력해도 도구가 바뀌지 않는다", s.tool === 'rect' && s.ti === 'b' && s.active === 'ti', { tool: s.tool, ti: s.ti, active: s.active });
await ev('document.activeElement.blur()');
await tap(K.bKo);
s = await snap();
check("입력칸 밖에서 key 'ㅠ'·code KeyB → 펜", s.tool === 'pen', s.tool);

// ── 화소 중심 클릭(zoom 8·12·16) ──
for (const zoom of [8, 12, 16]) {
  for (const [x, y] of [[0, 0], [31, 31], [15, 7]]) {
    await reset();
    await ev(`__qa.apply({ type: 'view.set', patch: { zoom: ${zoom} } })`);
    const c = await p2c(x, y);
    if (c.x < m.left || c.y < m.top || c.x >= m.left + m.cssWidth || c.y >= m.top + m.cssHeight) {
      results.push(`SKIP [dpr ${dpr}] zoom ${zoom} 화소 (${x},${y}) 중심이 캔버스 밖 ${JSON.stringify(c)}`);
      continue;
    }
    await click(c);
    const op = await ev('__qa.opaque()');
    const calls = await ev('__qa.calls');
    check(`zoom ${zoom} 화소 (${x},${y}) 중심 클릭 → 그 화소만 바뀜`, op.length === 1 && op[0] === `${x},${y}` && calls.join('|') === `pen.down ${x},${y} b0|pen.up ${x},${y}`, { c, op, calls });
  }
}

// ── 경계 ±0.5 css px ──
for (const zoom of [8, 12]) {
  for (const [bx, by] of [[5, 7], [16, 20]]) {
    for (const side of [0.5, -0.5]) {
      await reset();
      await ev(`__qa.apply({ type: 'view.set', patch: { zoom: ${zoom} } })`);
      const b = await ev(`__qa.boundaryClient(${bx}, ${by})`);
      const cy = (await p2c(bx, by)).y;
      const p = { x: b.x + side, y: cy };
      await mouse('mouseMoved', p);
      await sleep(20);
      const hover = (await snap()).hover;
      await click(p);
      const op = await ev('__qa.opaque()');
      const seenDown = (await ev('__qa.seen')).find((l) => l.startsWith('pointerdown'));
      const expectX = side > 0 ? bx : bx - 1;
      check(`zoom ${zoom} 화소 ${bx} 왼쪽 경계 ${side > 0 ? '+' : ''}${side} css: 미리보기 칸 = 칠한 칸 = ${expectX}`,
        hover !== null && op.length === 1 && op[0] === `${hover.x},${hover.y}` && hover.x === expectX && hover.y === by, { p, hover, op, seenDown });
    }
  }
}

// ── Space 끌기 ──
await reset();
await ev('__qa.setPixel(3, 3, [8, 248, 248, 255])');
let h0 = await ev('__qa.celHash()');
let s0 = await snap();
await key('keyDown', K.space);
await sleep(20);
const cursorGrab = (await snap()).cursor;
const start = await p2c(10, 10);
await mouse('mouseMoved', start);
await mouse('mousePressed', start, { button: 'left', buttons: 1, clickCount: 1 });
await sleep(20);
const cursorGrabbing = (await snap()).cursor;
for (let i = 1; i <= 5; i++) await mouse('mouseMoved', { x: start.x + 2 * i, y: start.y - i }, { buttons: 1 });
await mouse('mouseReleased', { x: start.x + 10, y: start.y - 5 }, { button: 'left', buttons: 0, clickCount: 1 });
await key('keyUp', { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
await sleep(30);
s = await snap();
let h1 = await ev('__qa.celHash()');
check('Space 끌기: pan만 바뀌고(zoom 그대로) 셀 해시·undoDepth 그대로, 도구 호출 없음',
  s.view.zoom === s0.view.zoom && s.view.panX === Math.round(s0.view.panX + 10 * dpr) && s.view.panY === Math.round(s0.view.panY - 5 * dpr) && h1 === h0 && s.undoDepth === s0.undoDepth && (await ev('__qa.calls')).length === 0,
  { before: s0.view, after: s.view, hashSame: h1 === h0, undo: [s0.undoDepth, s.undoDepth] });
check("Space 커서 'grab' → 끌기 중 'grabbing' → 뗀 뒤 도구 커서", cursorGrab === 'grab' && cursorGrabbing === 'grabbing' && s.cursor === 'crosshair', { cursorGrab, cursorGrabbing, after: s.cursor });

// ── 휠 ──
await reset();
const ZL = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];
const wc = await p2c(15, 7);
const zooms = [];
for (let i = 0; i < 20; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wc.x, y: wc.y, deltaX: 0, deltaY: -100 });
  await sleep(30);
  zooms.push((await snap()).view.zoom);
}
for (let i = 0; i < 30; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wc.x, y: wc.y, deltaX: 0, deltaY: 120 });
  await sleep(30);
  zooms.push((await snap()).view.zoom);
}
for (let i = 0; i < 5; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wc.x, y: wc.y, deltaX: 0, deltaY: -7 });
  await sleep(200);
  zooms.push((await snap()).view.zoom);
}
s = await snap();
const wheelSeen = (await ev('__qa.seen')).filter((l) => l.startsWith('wheel'));
check('휠: zoom이 늘 ZOOM_LEVELS 값, 페이지 스크롤 없음, 모든 wheel 이벤트 preventDefault',
  zooms.every((z) => ZL.includes(z)) && s.scrollY === 0 && wheelSeen.length > 0 && wheelSeen.every((l) => l.includes('prevented=true')),
  { zooms, scrollY: s.scrollY, wheelEvents: wheelSeen.length, dy: [...new Set(wheelSeen.map((l) => l.split('dy=')[1]))], notPrevented: wheelSeen.filter((l) => !l.includes('prevented=true')) });
check('휠: 확대 끝 64·축소 끝 1에서 멈춘다', zooms.includes(64) && zooms.includes(1), zooms);

// ── Alt 클릭 ──
await reset();
await ev('__qa.setPixel(15, 7, [248, 8, 8, 255])');
h0 = await ev('__qa.celHash()');
s0 = await snap();
await key('rawKeyDown', K.alt, ALT);
await click(await p2c(15, 7), { modifiers: ALT });
await key('keyUp', K.alt, 0);
s = await snap();
h1 = await ev('__qa.celHash()');
check('펜에서 Alt 클릭: 화소 그대로, primary = 그 화소 색, state.tool 그대로',
  h1 === h0 && s.undoDepth === s0.undoDepth && s.primary.r === 248 && s.primary.g === 8 && s.primary.b === 8 && s.primary.a === 255 && s.tool === 'pen',
  { primary: s.primary, tool: s.tool, calls: await ev('__qa.calls') });

// ── 끌기 중 Esc ──
await reset();
await ev(`__qa.apply({ type: 'selection.set', rect: { x: 0, y: 0, w: 4, h: 4 } })`);
await ev('__qa.setPixel(20, 20, [8, 248, 248, 255])');
h0 = await ev('__qa.celHash()');
s0 = await snap();
const a = await p2c(0, 0);
const b2 = await p2c(3, 0);
await mouse('mouseMoved', a);
await mouse('mousePressed', a, { button: 'left', buttons: 1, clickCount: 1 });
await mouse('mouseMoved', b2, { buttons: 1 });
await sleep(20);
const midOpaque = await ev('__qa.opaque()');
await key('rawKeyDown', K.esc);
await key('keyUp', K.esc);
await sleep(20);
await mouse('mouseMoved', await p2c(5, 0), { buttons: 1 });
await mouse('mouseReleased', await p2c(5, 0), { button: 'left', buttons: 0, clickCount: 1 });
await sleep(30);
s = await snap();
h1 = await ev('__qa.celHash()');
const escSeen = (await ev('__qa.seen')).filter((l) => l.startsWith('keydown Escape'));
check('끌기 중 Esc: 셀 해시 획 전과 같음, undoDepth 그대로, 선택 영역 유지',
  midOpaque.length > 1 && h1 === h0 && s.undoDepth === s0.undoDepth && JSON.stringify(s.selection) === JSON.stringify({ x: 0, y: 0, w: 4, h: 4 }) && !s.busy,
  { midOpaque, hashSame: h1 === h0, undo: [s0.undoDepth, s.undoDepth], selection: s.selection, calls: await ev('__qa.calls'), escSeen });
// 누르지 않을 때 Esc는 단축키 표대로 선택 해제
await tap(K.esc);
s = await snap();
check('누르지 않을 때 Esc는 선택 영역을 해제한다(단축키 표)', s.selection === null, s.selection);

// ── 오른쪽 클릭 ──
await reset();
await click(await p2c(2, 1), { button: 'right' });
const px = await ev('__qa.pixel(2, 1)');
const cm = (await ev('__qa.seen')).filter((l) => l.startsWith('contextmenu'));
check('오른쪽 클릭: contextmenu preventDefault, 보조 색(#f8f8f8)으로 칠함',
  cm.length > 0 && cm.every((l) => l.includes('prevented=true')) && px.join(',') === '248,248,248,255',
  { cm, px, calls: await ev('__qa.calls') });

// ── Alt+N ──
await reset();
await key('rawKeyDown', K.alt, ALT);
await tap(K.altN, ALT);
await key('keyUp', K.alt, 0);
s = await snap();
check('Alt+N: 프레임 복제(2개), state.tool 그대로', s.frames === 2 && s.activeFrame === 1 && s.tool === 'pen',
  { frames: s.frames, tool: s.tool, seen: (await ev('__qa.seen')).filter((l) => l.startsWith('keydown')) });

// ── 추가 관찰: 그리는 중 Ctrl+Z 무시, Space를 입력칸에서 누르면 화면 이동 준비 안 함 ──
await reset();
const c0 = await p2c(1, 1);
await mouse('mouseMoved', c0);
await mouse('mousePressed', c0, { button: 'left', buttons: 1, clickCount: 1 });
await key('rawKeyDown', K.ctrlZ, CTRL);
await key('keyUp', K.ctrlZ, CTRL);
await mouse('mouseReleased', c0, { button: 'left', buttons: 0, clickCount: 1 });
await sleep(30);
s = await snap();
check('그리는 중 Ctrl+Z는 무시되고 획이 커밋된다', s.undoDepth === 1 && (await ev('__qa.opaque()')).join('|') === '1,1', { undo: s.undoDepth, sent: await ev('__qa.sent') });

await reset();
await ev("document.getElementById('ti').value = ''");
await click({ x: 540, y: 70 });
await key('keyDown', K.space);
await key('keyUp', { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
await ev('document.activeElement.blur()');
await click(await p2c(4, 4));
s = await snap();
check('입력칸에서 누른 Space는 입력칸에 들어가고 화면 이동 준비를 하지 않는다', s.ti === ' ' && (await ev('__qa.opaque()')).join('|') === '4,4', { ti: s.ti });

console.log(`RESULT ${fails === 0 ? 'ALL PASS' : fails + ' FAIL'}`);
console.log(results.join('\n'));
ws.close();
chrome.kill();
process.exit(fails === 0 ? 0 : 1);
