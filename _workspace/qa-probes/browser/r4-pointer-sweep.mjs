// 계획 개정 4(editor-architect): fix-canvas-pointer-mapping 항목의 (브라우저) 회귀 기준. 통합 검증 N5.
// 문서의 행(또는 열)마다 다른 색을 칠하고, 스크린샷에서 장치 화소 줄 B마다 어느 문서 화소가 보이는지 읽는다.
// 그 줄에 포인터를 두었을 때 hover 화소가 같은지 두 위치에서 잰다.
//   edge   = B / dpr          실제 마우스가 정수 장치 화소에서 내는 위치
//   center = (B + 0.5) / dpr  장치 화소 가운데
// 그다음 고른 화소마다 첫 장치 화소 줄과 마지막 장치 화소 줄을 정수 위치에서 펜으로 클릭해 그 화소만 칠해지는지 본다.
// 줌 16은 32×32 문서, 줌 1은 64×64 문서를 쓴다. pan 0, 격자 끔.
//
// 실행(개발 서버가 떠 있어야 한다. 프로젝트 루트에서):
//   node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/r4-pointer-sweep.mjs --url http://localhost:5180/ --width 1280 --height 800 --dpr 1
//   node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/r4-pointer-sweep.mjs --url http://localhost:5180/ --width 1280 --height 800 --force-dsf 1.25
//   (--force-dsf 1, 1.5, 1.75, 2도 같은 방법으로 실행한다)
// 판정: 출력 JSON의 result.pass가 true다. 모든 sweeps 항목의 edgeMismatch·centerMismatch가 0이고 모든 clicks 항목의 ok가 true라는 뜻이다.
// 참고 값: 각 sweeps 항목의 deviceEdge는 "첫 화소가 보이는 장치 줄 − floor((버퍼 크기 − 문서 크기 × 줌) / 2)", 곧 브라우저가 버퍼 0행(0열)을 그린 장치 화소 위치다.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CASES = [
  { zoom: 16, size: 32 },
  { zoom: 1, size: 64 },
];

export default async function (page) {
  const root = process.cwd();
  const { decode } = await import(pathToFileURL(path.join(root, 'node_modules', 'fast-png', 'lib', 'index.js')).href);
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const frame = () => ev(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const hoverNow = async () => (await ev(() => window.__pxe.summary())).hover;

  /** 행(axis 'row') 또는 열(axis 'col') i를 색 (4i+2, 40, 200)으로 칠한다 */
  async function paint(axis, N) {
    await run({ type: 'document.new', options: { width: N, height: N } });
    for (let i = 0; i < N; i++) {
      await run({ type: 'color.setPrimary', color: { r: 4 * i + 2, g: 40, b: 200, a: 255 } });
      const pts = axis === 'row' ? [{ x: 0, y: i }, { x: N - 1, y: i }] : [{ x: i, y: 0 }, { x: i, y: N - 1 }];
      await ev((p) => window.__pxe.stroke('line', p, { button: 0 }), pts);
    }
  }

  async function sweep(axis, zoom, N) {
    await paint(axis, N);
    await run({ type: 'view.set', patch: { zoom, panX: 0, panY: 0, showGrid: false } });
    await page.mouse.move(1, 1);
    await frame();
    const info = await ev((N) => {
      const c = document.getElementById('pxe-canvas');
      const r = c.getBoundingClientRect();
      return {
        dpr: devicePixelRatio, w: c.width, h: c.height,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        p0: window.__pxe.pixelToClient(0, 0), pN: window.__pxe.pixelToClient(N - 1, N - 1), mid: window.__pxe.pixelToClient(N / 2, N / 2),
      };
    }, N);
    const img = decode(await page.screenshot());
    const d = info.dpr;
    const shownAt = (x, y) => {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) return null;
      const i = (y * img.width + x) * img.channels;
      if (img.data[i + 1] !== 40 || img.data[i + 2] !== 200) return null;
      const v = (img.data[i] - 2) / 4;
      return Number.isInteger(v) && v >= 0 && v < N ? v : null;
    };
    const fixedDev = axis === 'row' ? Math.round(info.mid.x * d) : Math.round(info.mid.y * d);
    const fixedClient = axis === 'row' ? info.mid.x : info.mid.y;
    const from = Math.floor((axis === 'row' ? info.p0.y : info.p0.x) * d) - 2 * zoom;
    const to = Math.ceil((axis === 'row' ? info.pN.y : info.pN.x) * d) + 2 * zoom;
    const lines = [];
    for (let B = from; B <= to; B++) {
      const shown = axis === 'row' ? shownAt(fixedDev, B) : shownAt(B, fixedDev);
      if (shown !== null) lines.push({ B, shown });
    }
    const runLen = new Map();
    for (const { shown } of lines) runLen.set(shown, (runLen.get(shown) ?? 0) + 1);
    const firstLine = new Map();
    const lastLine = new Map();
    for (const { B, shown } of lines) {
      if (!firstLine.has(shown)) firstLine.set(shown, B);
      lastLine.set(shown, B);
    }
    const mism = { edge: [], center: [] };
    for (const { B, shown } of lines) {
      for (const [kind, off] of [['edge', 0], ['center', 0.5]]) {
        const c = (B + off) / d;
        if (axis === 'row') await page.mouse.move(fixedClient, c);
        else await page.mouse.move(c, fixedClient);
        const hv = await hoverNow();
        const got = hv === null ? null : axis === 'row' ? hv.y : hv.x;
        if (got !== shown) mism[kind].push({ B, shown, hover: got });
      }
    }
    const bufSize = axis === 'row' ? info.h : info.w;
    const first0 = firstLine.get(0) ?? null;
    const sweepResult = {
      axis, zoom, size: N, dpr: d,
      canvas: { w: info.w, h: info.h }, rect: info.rect,
      deviceLines: lines.length,
      shownPixels: runLen.size,
      uniform: [...runLen.values()].every((n) => n === zoom),
      firstLineOfPixel0: first0,
      deviceEdge: first0 === null ? null : first0 - Math.floor((bufSize - N * zoom) / 2),
      edgeMismatch: mism.edge.length,
      centerMismatch: mism.center.length,
      edgeSamples: mism.edge.slice(0, 4),
      centerSamples: mism.center.slice(0, 4),
    };

    // 클릭: 고른 화소의 첫 줄과 마지막 줄을 정수 장치 화소 위치에서 펜으로 누른다. 한 번 누를 때마다 실행 취소로 되돌린다
    const clicks = [];
    const mid = N / 2;
    await run({ type: 'tool.select', tool: 'pen' });
    await run({ type: 'color.setPrimary', color: { r: 255, g: 0, b: 0, a: 255 } });
    for (const k of [1, 10, mid, N - 2]) {
      for (const [where, map] of [['first', firstLine], ['last', lastLine]]) {
        const B = map.get(k);
        if (B === undefined) {
          clicks.push({ axis, zoom, pixel: k, where, ok: false, reason: '화면에 보이지 않음' });
          continue;
        }
        const c = B / d;
        if (axis === 'row') await page.mouse.move(fixedClient, c);
        else await page.mouse.move(c, fixedClient);
        await page.mouse.down();
        await page.mouse.up();
        const at = (i) => (axis === 'row' ? { x: mid, y: i } : { x: i, y: mid });
        const got = await ev((ps) => ps.map((p) => window.__pxe.getPixel(p.x, p.y)), [at(k - 1), at(k), at(k + 1)]);
        const ok = got[1] === '#ff0000' && got[0] !== '#ff0000' && got[2] !== '#ff0000';
        clicks.push({ axis, zoom, pixel: k, where, deviceLine: B, client: c, ok, before: got[0], target: got[1], after: got[2] });
        if (got.some((v) => v === '#ff0000')) await run({ type: 'edit.undo' });
      }
    }
    // pixelToClient(화소 중심) 클릭은 원래 통과하던 경로다. 회귀가 없는지 함께 본다
    for (const p of [{ x: 0, y: 0 }, { x: N - 1, y: N - 1 }, { x: mid, y: 7 }]) {
      const c = await ev((p) => window.__pxe.pixelToClient(p.x, p.y), p);
      await page.mouse.move(c.x, c.y);
      await page.mouse.down();
      await page.mouse.up();
      const v = await ev((p) => window.__pxe.getPixel(p.x, p.y), p);
      clicks.push({ axis, zoom, pixel: p, where: 'pixelToClient', client: c, ok: v === '#ff0000', target: v });
      if (v === '#ff0000') await run({ type: 'edit.undo' });
    }
    await page.mouse.move(1, 1);
    return { sweepResult, clicks };
  }

  const sweeps = [];
  const clicks = [];
  for (const { zoom, size } of CASES) {
    for (const axis of ['row', 'col']) {
      const r = await sweep(axis, zoom, size);
      sweeps.push(r.sweepResult);
      clicks.push(...r.clicks);
    }
  }
  const pass = sweeps.every((s) => s.edgeMismatch === 0 && s.centerMismatch === 0 && s.uniform && s.shownPixels === s.size)
    && clicks.every((c) => c.ok);
  return {
    pass,
    summary: sweeps.map((s) => `${s.axis} zoom ${s.zoom}: edge ${s.edgeMismatch}, center ${s.centerMismatch}, deviceEdge ${s.deviceEdge}`),
    failedClicks: clicks.filter((c) => !c.ok),
    sweeps,
    clicks,
  };
}
