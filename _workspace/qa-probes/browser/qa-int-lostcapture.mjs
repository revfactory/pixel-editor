// 통합 검증: 획 도중 포인터 캡처를 잃으면(lostpointercapture) 획이 취소되는지. 캡처 해제 뒤 다음 포인터 이벤트에서 처리된다
export default async function (page) {
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const hash = () => ev(() => window.__pxe.celHash());
  const center = (x, y) => ev(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
  const out = {};
  await ev(() => {
    window.__qaLost = 0;
    document.getElementById('pxe-canvas').addEventListener('lostpointercapture', () => { window.__qaLost++; });
  });
  const h0 = await hash();
  const a = await center(4, 25);
  const b = await center(25, 27);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  out.mid = await hash();
  out.captured = await ev(() => { const c = document.getElementById('pxe-canvas'); const had = c.hasPointerCapture(1); if (had) c.releasePointerCapture(1); return had; });
  out.immediately = await hash();
  await page.mouse.move(b.x + 3, b.y + 3);
  out.afterNextMove = await hash();
  out.lostEvents = await ev(() => window.__qaLost);
  await page.mouse.up();
  out.end = await hash();
  out.summary = await ev(() => { const s = window.__pxe.summary(); return { undo: s.undoDepth, revision: s.revision }; });
  out.h0 = h0;
  out.pass = out.mid !== h0 && out.afterNextMove === h0 && out.end === h0 && out.summary.undo === 0;
  return out;
}
