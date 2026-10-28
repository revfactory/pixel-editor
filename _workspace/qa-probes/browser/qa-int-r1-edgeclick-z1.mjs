// 재검증(수정 1회차 뒤, qa-inspector): 줌 1에서 정수 좌표로 화소를 클릭하면 화면에 보이는 그 화소가 칠해지는지.
// 64×64 문서, 행 y마다 다른 색. 화면 스크린샷에서 행 20이 보이는 장치 화소 줄을 찾아 그 줄 가운데 열을 클릭한다.
// 실행: node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/qa-int-r1-edgeclick-z1.mjs --url http://localhost:5180/ --width 1280 --height 800 --dpr 1
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export default async function (page) {
  const root = process.cwd();
  const { decode } = await import(pathToFileURL(path.join(root, 'node_modules', 'fast-png', 'lib', 'index.js')).href);
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const N = 64;
  await run({ type: 'document.new', options: { width: N, height: N } });
  for (let y = 0; y < N; y++) {
    await run({ type: 'color.setPrimary', color: { r: 4 * y + 2, g: 40, b: 200, a: 255 } });
    await ev((y) => window.__pxe.stroke('line', [{ x: 0, y }, { x: 63, y }], { button: 0 }), y);
  }
  await run({ type: 'view.set', patch: { zoom: 1, panX: 0, panY: 0, showGrid: false } });
  await page.mouse.move(1, 1);
  await ev(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const info = await ev(() => ({ dpr: devicePixelRatio, mid: window.__pxe.pixelToClient(32, 20) }));
  const img = decode(await page.screenshot());
  const X = Math.round(info.mid.x * info.dpr);
  let rowB = null;
  for (let y = 0; y < img.height; y++) {
    const i = (y * img.width + X) * img.channels;
    if (img.data[i] === 4 * 20 + 2 && img.data[i + 1] === 40 && img.data[i + 2] === 200) { rowB = y; break; }
  }
  const results = [];
  for (const x of [10, 32, 50]) {
    const cx = (await ev((x) => window.__pxe.pixelToClient(x, 20), x)).x;
    await run({ type: 'color.setPrimary', color: { r: 255, g: 0, b: 0, a: 255 } });
    await page.mouse.move(cx, rowB / info.dpr);
    const hover = (await ev(() => window.__pxe.summary())).hover;
    await page.mouse.down();
    await page.mouse.up();
    const painted = [];
    for (const y of [19, 20, 21]) if ((await ev(([x, y]) => window.__pxe.getPixel(x, y), [x, y])) === '#ff0000') painted.push([x, y]);
    await run({ type: 'edit.undo' });
    results.push({ x, clientY: rowB / info.dpr, shownRow: 20, hover, painted });
  }
  return { dpr: info.dpr, deviceRowShowing20: rowB, results };
}
