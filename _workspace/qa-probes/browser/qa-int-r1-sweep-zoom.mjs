// 재검증(수정 1회차 뒤, qa-inspector): 낮은 줌(1·2·4·8)에서 정수 장치 화소 위치의 포인터가 화면에 보이는 문서 화소를 가리키는지.
// 64×64 문서의 행(또는 열)마다 다른 색을 칠하고, 장치 화소 줄 B마다 clientY = B / dpr(실제 마우스 위치)와 (B + 0.5) / dpr에 포인터를 둔다.
// 실행: node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/qa-int-r1-sweep-zoom.mjs --url http://localhost:5180/ --width 1280 --height 800 --dpr 1
//   또는 qa-int-forcedsf-run.mjs <이 파일> <dsf> http://localhost:5180/
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export default async function (page) {
  const root = process.cwd();
  const { decode } = await import(pathToFileURL(path.join(root, 'node_modules', 'fast-png', 'lib', 'index.js')).href);
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const frame = () => ev(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const N = 64;
  const out = [];
  for (const axis of ['row', 'col']) {
    await run({ type: 'document.new', options: { width: N, height: N } });
    for (let i = 0; i < N; i++) {
      await run({ type: 'color.setPrimary', color: { r: 4 * i + 2, g: 40, b: 200, a: 255 } });
      const pts = axis === 'row' ? [{ x: 0, y: i }, { x: N - 1, y: i }] : [{ x: i, y: 0 }, { x: i, y: N - 1 }];
      await ev((p) => window.__pxe.stroke('line', p, { button: 0 }), pts);
    }
    for (const zoom of [1, 2, 4, 8]) {
      await run({ type: 'view.set', patch: { zoom, panX: 0, panY: 0, showGrid: false } });
      await page.mouse.move(1, 1);
      await frame();
      const info = await ev((N) => {
        const c = document.getElementById('pxe-canvas');
        const r = c.getBoundingClientRect();
        return { dpr: devicePixelRatio, w: c.width, h: c.height, top: r.top, left: r.left, cssW: r.width, cssH: r.height, p0: window.__pxe.pixelToClient(0, 0), pN: window.__pxe.pixelToClient(N - 1, N - 1), mid: window.__pxe.pixelToClient(N / 2, N / 2) };
      }, N);
      const img = decode(await page.screenshot());
      const d = info.dpr;
      const shownAt = (x, y) => {
        const i = (y * img.width + x) * img.channels;
        if (img.data[i + 1] !== 40 || img.data[i + 2] !== 200) return null;
        const v = (img.data[i] - 2) / 4;
        return Number.isInteger(v) ? v : null;
      };
      const fixed = axis === 'row' ? Math.round(info.mid.x * d) : Math.round(info.mid.y * d);
      const from = Math.floor((axis === 'row' ? info.p0.y : info.p0.x) * d) - zoom;
      const to = Math.ceil((axis === 'row' ? info.pN.y : info.pN.x) * d) + zoom;
      let total = 0;
      const bad = { edge: 0, center: 0 };
      const samples = [];
      for (let B = from; B <= to; B++) {
        const shown = axis === 'row' ? shownAt(fixed, B) : shownAt(B, fixed);
        if (shown === null) continue;
        total++;
        for (const [kind, off] of [['edge', 0], ['center', 0.5]]) {
          const c = (B + off) / d;
          if (axis === 'row') await page.mouse.move(info.mid.x, c);
          else await page.mouse.move(c, info.mid.y);
          const hv = (await ev(() => window.__pxe.summary())).hover;
          const got = hv === null ? null : axis === 'row' ? hv.y : hv.x;
          if (got !== shown) {
            bad[kind]++;
            if (samples.length < 4) samples.push({ kind, B, shown, hover: got });
          }
        }
      }
      out.push({ axis, zoom, canvas: [info.w, info.h], rect: { left: info.left, top: info.top, cssW: info.cssW, cssH: info.cssH }, deviceLines: total, edgeMismatch: bad.edge, centerMismatch: bad.center, samples });
    }
  }
  return out;
}
