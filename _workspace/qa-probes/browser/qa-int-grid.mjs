// 통합 검증: 격자 표시 조건(render-canvas#7), 그리면 미리보기·상태 표시줄 갱신(app-main#6), 창 크기 변경 뒤 캔버스 설정(app-main#7)
const results = [];
const check = (id, pass, detail) => results.push({ id, pass: !!pass, detail });

export default async function (page) {
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // 문서 전체를 한 색으로 채운다
  await run({ type: 'color.setPrimary', color: { r: 100, g: 100, b: 100, a: 255 } });
  await ev(() => window.__pxe.stroke('fill', [{ x: 0, y: 0 }]));
  await page.mouse.move(3, 3);
  // 화소 (10,10)과 (11,10) 경계의 장치 열과 (10,10) 중심의 색
  const sample = () => ev(() => {
    const c = document.getElementById('pxe-canvas');
    const r = c.getBoundingClientRect();
    const z = window.__pxe.summary().view.zoom;
    const p = window.__pxe.pixelToClient(10, 10);
    const cx = Math.floor(((p.x - r.left) * c.width) / r.width);
    const cy = Math.floor(((p.y - r.top) * c.height) / r.height);
    const g = c.getContext('2d');
    const boundaryX = cx + Math.ceil(z / 2) - (z % 2 === 0 ? 0 : 0);
    // 경계 바로 오른쪽 열(다음 화소의 첫 열)에서 격자선을 찾는다
    const row = Array.from(g.getImageData(cx, cy, z + 1, 1).data);
    const cols = [];
    for (let i = 0; i < row.length; i += 4) cols.push(row[i]);
    return { z, center: cols[0], cols };
  });
  const out = {};
  await run({ type: 'view.set', patch: { zoom: 8, showGrid: true } });
  await frame();
  out.z8grid = await sample();
  await run({ type: 'view.set', patch: { showGrid: false } });
  await frame();
  out.z8nogrid = await sample();
  await run({ type: 'view.set', patch: { zoom: 3, showGrid: true } });
  await frame();
  out.z3grid = await sample();
  await run({ type: 'view.set', patch: { zoom: 4, showGrid: true } });
  await frame();
  out.z4grid = await sample();
  const lighter = (s) => s.cols.some((v) => v > 110);
  check('G1 격자: 줌 8·켬이면 보이고, 줌 8·끔과 줌 3·켬이면 없고, 줌 4·켬이면 보임', lighter(out.z8grid) && !lighter(out.z8nogrid) && !lighter(out.z3grid) && lighter(out.z4grid), out);

  // 그리면 미리보기와 상태 표시줄이 바뀐다
  await run({ type: 'document.new', options: { width: 32, height: 32 } });
  await run({ type: 'color.setPrimary', color: { r: 8, g: 8, b: 8, a: 255 } });
  await frame();
  const pv0 = await ev(() => Array.from(document.getElementById('pxe-preview-canvas').getContext('2d').getImageData(10, 10, 1, 1).data));
  const c = await ev(() => window.__pxe.pixelToClient(5, 5));
  await page.mouse.click(c.x, c.y);
  await frame();
  const pv1 = await ev(() => Array.from(document.getElementById('pxe-preview-canvas').getContext('2d').getImageData(10, 10, 1, 1).data));
  const coord = await ev(() => document.querySelector('.pxe-status-coord').textContent);
  check('G2 캔버스에 그리면 미리보기 캔버스(5,5 → 배율 2의 10,10)와 상태 표시줄 좌표가 갱신', pv1[0] === 8 && pv0[0] !== 8 && coord === '5, 5', { pv0, pv1, coord });

  // 창 크기 변경 뒤 캔버스 설정
  const res = [];
  for (const [w, h] of [[900, 600], [1440, 900], [1111, 777]]) {
    await page.setViewportSize({ width: w, height: h });
    await frame();
    await page.waitForTimeout(100);
    res.push(await ev(() => { const cv = document.getElementById('pxe-canvas'); const r = cv.getBoundingClientRect(); return { smoothing: cv.getContext('2d').imageSmoothingEnabled, w: cv.width, cssW: r.width, zoom: window.__pxe.summary().view.zoom }; }));
  }
  check('G3 창 크기를 바꾼 뒤에도 smoothing false, 버퍼 = CSS 크기, zoom 정수', res.every((r) => r.smoothing === false && Number.isInteger(r.zoom) && Math.abs(r.w - r.cssW) <= 1), res);
  return results;
}
