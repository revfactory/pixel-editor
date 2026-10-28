// 통합 검증: 편집 캔버스 버퍼를 devicePixelContentBoxSize(브라우저가 실제로 그리는 장치 화소 크기)에 맞추면
// 정수가 아닌 dpr에서도 행 높이가 고른지(고칠 방법 확인용, 소스는 바꾸지 않고 페이지 안에서만 크기를 바꾼다)
import base from './qa-int-dpr-v.mjs';
export default async function (page, h) {
  const box = await page.evaluate(() => new Promise((resolve) => {
    const c = document.getElementById('pxe-canvas');
    const ro = new ResizeObserver((entries) => {
      const e = entries[0];
      const d = e.devicePixelContentBoxSize?.[0];
      ro.disconnect();
      resolve({ before: [c.width, c.height], dpcb: d ? [d.inlineSize, d.blockSize] : null });
    });
    ro.observe(c, { box: 'device-pixel-content-box' });
  }));
  await page.evaluate((b) => {
    const c = document.getElementById('pxe-canvas');
    if (b.dpcb) { c.width = b.dpcb[0]; c.height = b.dpcb[1]; }
  }, box);
  const r = await base(page, h);
  return { box, editCol: r.editCol, canvas: r.info.canvas };
}
