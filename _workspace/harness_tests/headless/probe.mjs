// 헤드리스 실행기 시험: 캔버스 클릭 좌표 기록, 보간 설정 읽기, 키 입력 code, 화면 저장
export default async function (page, h) {
  await page.setContent(`<canvas id="c" width="32" height="32" style="width:256px;height:256px;image-rendering:pixelated"></canvas>
  <script>
    const c = document.getElementById('c'); const ctx = c.getContext('2d'); ctx.imageSmoothingEnabled = false;
    window.hits = []; window.keys = [];
    c.addEventListener('pointerdown', e => { const r = c.getBoundingClientRect();
      window.hits.push([Math.floor((e.clientX - r.left) * c.width / r.width), Math.floor((e.clientY - r.top) * c.height / r.height)]); });
    window.addEventListener('keydown', e => window.keys.push(e.code));
  </script>`);
  const box = await page.locator('#c').boundingBox();
  await page.mouse.click(box.x + 15 * 8 + 4, box.y + 7 * 8 + 4);
  await page.keyboard.press('KeyB');
  const r = await page.evaluate(() => ({ hits: window.hits, keys: window.keys,
    rendering: getComputedStyle(document.getElementById('c')).imageRendering,
    smoothing: document.getElementById('c').getContext('2d').imageSmoothingEnabled, dpr: devicePixelRatio }));
  r.shot = await h.shot('headless-probe');
  return r;
}
