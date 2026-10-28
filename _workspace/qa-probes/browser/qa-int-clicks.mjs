// 통합 검증: 화소 중심·경계 안쪽 클릭이 그 화소를 칠하는지(정수가 아닌 dpr에서). forcedsf 실행기와 함께 쓴다
export default async function (page) {
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const out = [];
  for (const zoomStep of [0, 1, -1]) {
    await ev(() => window.__pxe.run({ type: 'document.new', options: { width: 32, height: 32 } }));
    if (zoomStep === 1) await ev(() => window.__pxe.run({ type: 'view.zoomIn' }));
    if (zoomStep === -1) await ev(() => window.__pxe.run({ type: 'view.zoomOut' }));
    await ev(() => window.__pxe.run({ type: 'view.set', patch: { panX: 7, panY: -5 } }));
    const zoom = (await ev(() => window.__pxe.summary())).view.zoom;
    const info = await ev(() => { const c = document.getElementById('pxe-canvas'); const r = c.getBoundingClientRect(); return { w: c.width, h: c.height, cssW: r.width, cssH: r.height, left: r.left, top: r.top, dpr: devicePixelRatio }; });
    const cssPerPx = zoom / (info.w / info.cssW);
    const bad = [];
    for (const [x, y] of [[0, 0], [31, 31], [15, 7], [31, 0], [0, 31], [16, 16]]) {
      const c = await ev(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
      // 캔버스에 보이지 않는 화소(문서가 캔버스보다 큰 경우)는 건너뛴다
      if (c.x - cssPerPx / 2 < info.left || c.y - cssPerPx / 2 < info.top || c.x + cssPerPx / 2 > info.left + info.cssW || c.y + cssPerPx / 2 > info.top + info.cssH) { out.push({ skipped: [x, y, zoom] }); continue; }
      const probes = [[c.x, c.y], [c.x - cssPerPx / 2 + 0.5, c.y - cssPerPx / 2 + 0.5], [c.x + cssPerPx / 2 - 0.5, c.y + cssPerPx / 2 - 0.5]];
      for (const [px, py] of probes) {
        const before = await ev(() => window.__pxe.celCopy());
        await page.mouse.move(px, py);
        const hover = (await ev(() => window.__pxe.summary())).hover;
        await page.mouse.down();
        await page.mouse.up();
        const after = await ev(() => window.__pxe.celCopy());
        const changed = [];
        for (let i = 0; i < after.data.length; i += 4) if (after.data[i + 3] !== before.data[i + 3]) changed.push([(i / 4) % 32, Math.floor(i / 4 / 32)]);
        const ok = changed.length === 1 && changed[0][0] === x && changed[0][1] === y && hover && hover.x === x && hover.y === y;
        if (!ok) bad.push({ x, y, px, py, hover, changed });
        await ev(() => window.__pxe.run({ type: 'edit.undo' }));
      }
    }
    out.push({ zoom, info, bad });
  }
  return { pass: out.every((o) => o.bad === undefined || o.bad.length === 0), out };
}
