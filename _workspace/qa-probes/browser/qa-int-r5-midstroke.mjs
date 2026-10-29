// 통합 검증(개정 5): 사람이 브라우저에서 펜 획을 긋는 도중 MCP draw_pixel_map이 들어올 때의 결과를 본다.
// MCP 세션(_workspace/qa-probes/mcp-int/calls-midstroke.json)과 함께 실행한다.
export default async function (page, h) {
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(() => window.__pxe.summary().name === 'qa-mid', null, { timeout: 30000 });
  await page.waitForTimeout(300);
  const c = (x, y) => page.evaluate(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const revBefore = await page.evaluate(() => window.__pxe.summary().revision);
  const p0 = await c(1, 1);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  for (let x = 2; x <= 5; x++) { const p = await c(x, 1); await page.mouse.move(p.x, p.y); }
  const midCel = await page.evaluate(() => window.__pxe.readPixelMap({ x: 0, y: 0, width: 16, height: 16 }).rows);
  // MCP 세션에 획 도중임을 알린다(이름 바꾸기는 획 도중 액션이 되므로 쓰지 않고 알림을 쓴다)
  await page.evaluate(() => window.__pxe.run({ type: 'notice.show', level: 'info', text: 'qa-stroking' }));
  // MCP의 격자 그리기를 기다린다(셀 (12,12)이 칠해질 때까지)
  await page.waitForFunction(() => window.__pxe.getPixel(12, 12) !== '#00000000', null, { timeout: 20000 });
  const afterMcpCel = await page.evaluate(() => window.__pxe.readPixelMap({ x: 0, y: 0, width: 16, height: 16 }).rows);
  for (let y = 2; y <= 5; y++) { const p = await c(5, y); await page.mouse.move(p.x, p.y); }
  await page.mouse.up();
  await page.waitForTimeout(200);
  const finalCel = await page.evaluate(() => window.__pxe.readPixelMap({ x: 0, y: 0, width: 16, height: 16 }).rows);
  const sum = await page.evaluate(() => { const s = window.__pxe.summary(); return { undoDepth: s.undoDepth, revision: s.revision, notice: s.notice }; });
  // 화면과 셀 대조: 편집 캔버스의 각 화소 중심 색과 합성 색 비교(확인용으로만 getImageData를 쓴다)
  const screen = await page.evaluate(() => {
    const cv = document.getElementById('pxe-canvas');
    const ctx = cv.getContext('2d');
    const r = cv.getBoundingClientRect();
    const out = [];
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const p = window.__pxe.pixelToClient(x, y);
      const dx = Math.floor((p.x - r.left) * cv.width / r.width), dy = Math.floor((p.y - r.top) * cv.height / r.height);
      const d = ctx.getImageData(dx, dy, 1, 1).data;
      const comp = window.__pxe.getCompositePixel(x, y);
      const opaque = comp !== '#00000000';
      const hex = '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
      if (opaque && hex !== comp.slice(0, 7)) out.push({ x, y, screen: hex, cel: comp });
      if (!opaque && (hex === '#080808')) out.push({ x, y, screen: hex, cel: comp });
    }
    return out;
  });
  await page.evaluate(() => window.__pxe.run({ type: 'notice.show', level: 'info', text: 'qa-stroke-done' }));
  const shot = await h.shot('qa-int-r5-midstroke');
  await page.waitForFunction(() => window.__pxe.summary().name === 'qa-done', null, { timeout: 30000 });
  const afterUndo = await page.evaluate(() => window.__pxe.readPixelMap({ x: 0, y: 0, width: 16, height: 16 }).rows);
  return { revBefore, midCel, afterMcpCel, finalCel, sum, screenMismatch: screen, afterUndo, errors, shot };
}
