// 재검증(수정 1회차 뒤, qa-inspector): 화면에서 문서 화소 (10,10)의 맨 윗줄 장치 화소를 정수 좌표로 클릭하면 어느 화소가 칠해지는지.
// 실행: node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/qa-int-r1-edgeclick.mjs --url http://localhost:5180/ --width 1280 --height 800 --dpr 1
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export default async function (page) {
  const root = process.cwd();
  const { decode } = await import(pathToFileURL(path.join(root, 'node_modules', 'fast-png', 'lib', 'index.js')).href);
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  await run({ type: 'document.new', options: { width: 32, height: 32 } });
  await run({ type: 'view.set', patch: { showGrid: false } });
  // (10,9)는 검정, (10,10)은 흰색으로 칠해 두 화소의 화면 경계를 찾는다
  await run({ type: 'color.setPrimary', color: { r: 8, g: 8, b: 8, a: 255 } });
  await ev(() => window.__pxe.stroke('pen', [{ x: 10, y: 9 }], { button: 0 }));
  await run({ type: 'color.setPrimary', color: { r: 248, g: 248, b: 248, a: 255 } });
  await ev(() => window.__pxe.stroke('pen', [{ x: 10, y: 10 }], { button: 0 }));
  await page.mouse.move(1, 1);
  await ev(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const info = await ev(() => {
    const c = document.getElementById('pxe-canvas');
    const r = c.getBoundingClientRect();
    return { dpr: devicePixelRatio, w: c.width, h: c.height, top: r.top, cssH: r.height, zoom: window.__pxe.summary().view.zoom, c9: window.__pxe.pixelToClient(10, 9), c10: window.__pxe.pixelToClient(10, 10) };
  });
  const img = decode(await page.screenshot());
  const d = info.dpr;
  const X = Math.round(info.c10.x * d);
  const color = (y) => { const i = (y * img.width + X) * img.channels; return img.data[i]; };
  // 검정(8)에서 흰색(248)으로 바뀌는 첫 장치 화소 줄 = (10,10)의 맨 윗줄
  let firstWhite = null;
  for (let y = Math.floor(info.c9.y * d); y <= Math.ceil(info.c10.y * d); y++) if (color(y) > 200 && color(y - 1) < 60) { firstWhite = y; break; }
  const clientY = firstWhite / d;
  await run({ type: 'color.setPrimary', color: { r: 255, g: 0, b: 0, a: 255 } });
  await page.mouse.move(info.c10.x, clientY);
  const hover = (await ev(() => window.__pxe.summary())).hover;
  await page.mouse.down();
  await page.mouse.up();
  const px9 = await ev(() => window.__pxe.getPixel(10, 9));
  const px10 = await ev(() => window.__pxe.getPixel(10, 10));
  return { info, firstWhiteDeviceRow: firstWhite, shownAtClick: 'white (10,10)', clientY, hover, after: { '10,9': px9, '10,10': px10 } };
}
