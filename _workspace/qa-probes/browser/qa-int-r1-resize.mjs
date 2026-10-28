// 재검증(수정 1회차 뒤, qa-inspector): 정수가 아닌 배율에서 창 크기를 바꾼 뒤에도
// (1) 편집 캔버스 버퍼 = 브라우저가 그리는 장치 화소 크기(device-pixel-content-box), (2) 보간 꺼짐, (3) 문서 화소 폭·높이가 고름,
// (4) 화소 중심 클릭이 그 화소를 칠함, (5) 미리보기 캔버스 화소 폭이 고름을 확인한다.
// 창 크기는 CDP Browser.setWindowBounds로 바꾼다(page.setViewportSize는 배율 흉내를 1로 되돌려 쓰지 않는다).
// 실행: node _workspace/qa-probes/browser/qa-int-forcedsf-run.mjs _workspace/qa-probes/browser/qa-int-r1-resize.mjs <dsf> http://localhost:5180/
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function runs(values) {
  const out = [];
  let cur = null;
  let n = 0;
  for (const v of values) {
    if (v === cur) n++;
    else {
      if (cur !== null) out.push([cur, n]);
      cur = v;
      n = 1;
    }
  }
  if (cur !== null) out.push([cur, n]);
  return out;
}

const SIZES = [
  [1280, 800],
  [1000, 700],
  [1366, 768],
  [1111, 777],
  [1537, 865],
  [920, 641],
  [1280, 800],
];

export default async function (page) {
  const root = process.cwd();
  const { decode } = await import(pathToFileURL(path.join(root, 'node_modules', 'fast-png', 'lib', 'index.js')).href);
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const frame = () => ev(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');

  // 위쪽 절반: 세로 줄무늬(열마다 검정·흰색), 아래쪽 절반: 가로 줄무늬(행마다 검정·흰색)
  await run({ type: 'view.set', patch: { showGrid: false } });
  await run({ type: 'color.setPrimary', color: { r: 8, g: 8, b: 8, a: 255 } });
  await run({ type: 'color.setSecondary', color: { r: 248, g: 248, b: 248, a: 255 } });
  for (let x = 0; x < 32; x++) await ev(([x]) => window.__pxe.stroke('line', [{ x, y: 0 }, { x, y: 15 }], { button: x % 2 === 0 ? 0 : 2 }), [x]);
  for (let y = 16; y < 32; y++) await ev(([y]) => window.__pxe.stroke('line', [{ x: 0, y }, { x: 31, y }], { button: y % 2 === 0 ? 0 : 2 }), [y]);
  const undoBase = (await ev(() => window.__pxe.summary())).undoDepth;

  const out = [];
  for (const [w, h] of SIZES) {
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: w, height: h } });
    await page.waitForTimeout(150);
    await frame();
    // 줌을 고정해 크기마다 같은 조건으로 잰다(16이면 32×32 문서가 512 장치 화소)
    await run({ type: 'view.set', patch: { zoom: 16, panX: 0, panY: 0 } });
    await page.mouse.move(1, 1);
    await frame();
    const info = await ev(() => new Promise((resolve) => {
      const c = document.getElementById('pxe-canvas');
      const ro = new ResizeObserver((entries) => {
        ro.disconnect();
        const e = entries[0];
        const box = e.devicePixelContentBoxSize ? e.devicePixelContentBoxSize[0] : null;
        const r = c.getBoundingClientRect();
        const p = document.getElementById('pxe-preview-canvas');
        const pr = p.getBoundingClientRect();
        resolve({
          inner: [innerWidth, innerHeight],
          dpr: devicePixelRatio,
          w: c.width,
          h: c.height,
          box: box ? [box.inlineSize, box.blockSize] : null,
          rect: { left: r.left, top: r.top, width: r.width, height: r.height },
          smoothing: c.getContext('2d').imageSmoothingEnabled,
          rendering: c.style.imageRendering,
          zoom: window.__pxe.summary().view.zoom,
          p00: window.__pxe.pixelToClient(0, 0),
          p31: window.__pxe.pixelToClient(31, 31),
          preview: { w: p.width, cssW: pr.width, left: pr.left, top: pr.top, cssH: pr.height },
        });
      });
      ro.observe(c, { box: 'device-pixel-content-box' });
    }));
    const img = decode(await page.screenshot());
    const d = info.dpr;
    const at = (x, y) => {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) return 'o';
      const i = (y * img.width + x) * img.channels;
      const r = img.data[i];
      return r < 60 ? 'B' : r > 200 ? 'W' : 'o';
    };
    const inner = (a) => a.slice(1, -1);
    const lens = (vals) => inner(runs(vals).filter(([v]) => v !== 'o').map(([, n]) => n));
    // 위쪽 절반의 한 행(문서 y=8 근처)에서 열 폭, 아래쪽 절반의 한 열(문서 x=8)에서 행 높이
    const rowY = Math.round((info.p00.y + ((info.p31.y - info.p00.y) * 8) / 31) * d);
    const colX = Math.round((info.p00.x + ((info.p31.x - info.p00.x) * 8) / 31) * d);
    const rowVals = [];
    for (let x = Math.floor(info.p00.x * d) - 20; x < Math.ceil(info.p31.x * d) + 20; x++) rowVals.push(at(x, rowY));
    const colVals = [];
    for (let y = Math.ceil((info.p00.y + ((info.p31.y - info.p00.y) * 16.5) / 31) * d); y < Math.ceil(info.p31.y * d) + 20; y++) colVals.push(at(colX, y));
    const colW = lens(rowVals);
    const rowH = lens(colVals);
    const pv = info.preview;
    const pVals = [];
    const pRowY = Math.round((pv.top + pv.cssH * 0.25) * d);
    for (let x = Math.round(pv.left * d); x < Math.round((pv.left + pv.cssW) * d); x++) pVals.push(at(x, pRowY));
    const pW = lens(pVals);
    // 화소 중심 클릭: (0,0), (31,31), (16,16)
    const clicks = [];
    for (const [x, y] of [[0, 0], [31, 31], [16, 16]]) {
      const c = await ev(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
      const before = await ev(() => window.__pxe.celCopy());
      await ev(() => window.__pxe.run({ type: 'color.setPrimary', color: { r: 255, g: 0, b: 0, a: 255 } }));
      await page.mouse.move(c.x, c.y);
      const hover = (await ev(() => window.__pxe.summary())).hover;
      await page.mouse.down();
      await page.mouse.up();
      const after = await ev(() => window.__pxe.celCopy());
      const changed = [];
      for (let i = 0; i < after.data.length; i += 4) if (after.data[i] !== before.data[i] || after.data[i + 3] !== before.data[i + 3]) changed.push([(i / 4) % 32, Math.floor(i / 4 / 32)]);
      await ev(() => window.__pxe.run({ type: 'edit.undo' }));
      clicks.push({ px: [x, y], hover, changed, ok: hover !== null && hover.x === x && hover.y === y && changed.length === 1 && changed[0][0] === x && changed[0][1] === y });
    }
    const uni = (a, z) => a.length > 0 && a.every((n) => n === z);
    out.push({
      window: [w, h],
      inner: info.inner,
      buffer: [info.w, info.h],
      deviceBox: info.box,
      bufferEqualsBox: info.box !== null && info.box[0] === info.w && info.box[1] === info.h,
      rect: info.rect,
      smoothing: info.smoothing,
      rendering: info.rendering,
      zoom: info.zoom,
      colWidths: { uniform: uni(colW, info.zoom), set: [...new Set(colW)], n: colW.length },
      rowHeights: { uniform: uni(rowH, info.zoom), set: [...new Set(rowH)], n: rowH.length },
      preview: { w: pv.w, cssW: pv.cssW, ratio: (pv.cssW * d) / pv.w, widths: [...new Set(pW)], n: pW.length },
      clicks: clicks.every((c) => c.ok) ? 'ok' : clicks,
    });
  }
  const undoEnd = (await ev(() => window.__pxe.summary())).undoDepth;
  return { undoBase, undoEnd, out };
}
