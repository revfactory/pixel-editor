// 재검증(수정 1회차 뒤, qa-inspector): 장치 화소 한 줄마다 "화면에 보이는 문서 화소"와 "그 자리에 포인터를 두었을 때 hover 화소"가 같은지.
// 실제 마우스는 정수 장치 화소 위치(clientY = B / dpr)에서 이벤트를 낸다. 그 위치와 장치 화소 가운데((B + 0.5) / dpr) 두 가지로 잰다.
// mode 'old'는 수정 전 syncSize(clientWidth·clientHeight × dpr 반올림)를 페이지 안에서 흉내 내어 같은 측정을 한다(소스는 바꾸지 않는다).
// 실행: node _workspace/qa-probes/browser/qa-int-forcedsf-run.mjs _workspace/qa-probes/browser/qa-int-r1-sweep.mjs <dsf> http://localhost:5180/
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export default async function (page) {
  const root = process.cwd();
  const { decode } = await import(pathToFileURL(path.join(root, 'node_modules', 'fast-png', 'lib', 'index.js')).href);
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const frame = () => ev(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const N = 32;

  async function paint(axis) {
    await run({ type: 'document.new', options: { width: N, height: N } });
    await run({ type: 'view.set', patch: { showGrid: false } });
    for (let i = 0; i < N; i++) {
      await run({ type: 'color.setPrimary', color: { r: 8 * i + 4, g: 40, b: 200, a: 255 } });
      const pts = axis === 'row' ? [{ x: 0, y: i }, { x: N - 1, y: i }] : [{ x: i, y: 0 }, { x: i, y: N - 1 }];
      await ev((p) => window.__pxe.stroke('line', p, { button: 0 }), pts);
    }
  }

  async function oldSize() {
    // 수정 전 식: Math.round(clientWidth × dpr), Math.round(clientHeight × dpr). 크기를 바꾼 뒤 다시 그리게 view.set을 보낸다
    const r = await ev(() => {
      const c = document.getElementById('pxe-canvas');
      const w = Math.round(c.clientWidth * devicePixelRatio);
      const h = Math.round(c.clientHeight * devicePixelRatio);
      c.width = w;
      c.height = h;
      c.getContext('2d').imageSmoothingEnabled = false;
      return [w, h];
    });
    const v = (await ev(() => window.__pxe.summary())).view;
    await run({ type: 'view.set', patch: { panX: v.panX + 1 } });
    await run({ type: 'view.set', patch: { panX: v.panX } });
    return r;
  }

  async function sweep(axis, mode) {
    await paint(axis);
    let forced = null;
    if (mode === 'old') forced = await oldSize();
    await page.mouse.move(2, 2);
    await frame();
    const info = await ev((N) => {
      const c = document.getElementById('pxe-canvas');
      const r = c.getBoundingClientRect();
      return { dpr: devicePixelRatio, w: c.width, h: c.height, left: r.left, top: r.top, cssW: r.width, cssH: r.height, zoom: window.__pxe.summary().view.zoom, p0: window.__pxe.pixelToClient(0, 0), pN: window.__pxe.pixelToClient(N - 1, N - 1), mid: window.__pxe.pixelToClient(N / 2, N / 2) };
    }, N);
    const img = decode(await page.screenshot());
    const d = info.dpr;
    const at = (x, y) => {
      const i = (y * img.width + x) * img.channels;
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
      if (g !== 40 || b !== 200) return null;
      return (r - 4) / 8;
    };
    const fixed = axis === 'row' ? Math.round(info.mid.x * d) : Math.round(info.mid.y * d);
    const from = Math.floor((axis === 'row' ? info.p0.y : info.p0.x) * d) - info.zoom;
    const to = Math.ceil((axis === 'row' ? info.pN.y : info.pN.x) * d) + info.zoom;
    const rows = [];
    for (let B = from; B <= to; B++) {
      const shown = axis === 'row' ? at(fixed, B) : at(B, fixed);
      if (shown === null || !Number.isInteger(shown)) continue;
      rows.push({ B, shown });
    }
    // 화면에 보이는 각 문서 화소의 장치 화소 줄 수
    const runLen = {};
    for (const r of rows) runLen[r.shown] = (runLen[r.shown] ?? 0) + 1;
    const lens = Object.values(runLen).slice(1, -1);
    const mism = { edge: [], center: [] };
    for (const { B, shown } of rows) {
      for (const [kind, off] of [['edge', 0], ['center', 0.5]]) {
        const c = (B + off) / d;
        if (axis === 'row') await page.mouse.move(info.mid.x, c);
        else await page.mouse.move(c, info.mid.y);
        const hv = (await ev(() => window.__pxe.summary())).hover;
        const got = hv === null ? null : axis === 'row' ? hv.y : hv.x;
        if (got !== shown) mism[kind].push({ B, shown, hover: got });
      }
    }
    return {
      axis,
      mode,
      forced,
      canvas: { w: info.w, h: info.h, left: info.left, top: info.top, cssW: info.cssW, cssH: info.cssH, zoom: info.zoom },
      deviceRows: rows.length,
      uniform: lens.every((n) => n === info.zoom),
      runLengths: [...new Set(Object.values(runLen))],
      edgeMismatch: mism.edge.length,
      centerMismatch: mism.center.length,
      edgeSamples: mism.edge.slice(0, 6),
      centerSamples: mism.center.slice(0, 6),
    };
  }

  const out = [];
  for (const mode of ['new', 'old']) for (const axis of ['row', 'col']) out.push(await sweep(axis, mode));
  return out;
}
