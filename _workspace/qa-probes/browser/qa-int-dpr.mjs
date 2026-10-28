// 통합 검증(qa-inspector) 브라우저 시나리오 4: 정수가 아닌 devicePixelRatio에서 편집 캔버스·미리보기 캔버스의 화소 폭이 고른지.
// 실제 화면(스크린샷, 장치 화소)에서 줄무늬 문서의 색 구간 길이를 잰다.
// 실행: headless-run.mjs <이 파일> --url http://localhost:5181/ --width 1280 --height 800 --dpr 1.5
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function runs(values) {
  const out = [];
  let cur = null;
  let n = 0;
  for (const v of values) {
    if (v === cur) n++;
    else {
      if (cur !== null) out.push([cur, n]);
      cur = v;
      n = 1;
    }
  }
  if (cur !== null) out.push([cur, n]);
  return out;
}

export default async function (page) {
  const root = process.cwd();
  const { decode } = await import(pathToFileURL(path.join(root, 'node_modules', 'fast-png', 'lib', 'index.js')).href);
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  await run({ type: 'view.set', patch: { showGrid: false } });
  // 세로 줄무늬: 짝수 열 검정, 홀수 열 흰색 / 가로 줄무늬는 아래 절반
  await run({ type: 'color.setPrimary', color: { r: 8, g: 8, b: 8, a: 255 } });
  await run({ type: 'color.setSecondary', color: { r: 248, g: 248, b: 248, a: 255 } });
  for (let x = 0; x < 32; x++) {
    await ev(([x]) => window.__pxe.stroke('line', [{ x, y: 0 }, { x, y: 15 }], { button: x % 2 === 0 ? 0 : 2 }), [x]);
  }
  for (let y = 16; y < 32; y++) {
    await ev(([y]) => window.__pxe.stroke('line', [{ x: 0, y }, { x: 31, y }], { button: y % 2 === 0 ? 0 : 2 }), [y]);
  }
  await page.mouse.move(2, 2);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const info = await ev(() => {
    const c = document.getElementById('pxe-canvas');
    const r = c.getBoundingClientRect();
    const p = document.getElementById('pxe-preview-canvas');
    const pr = p.getBoundingClientRect();
    const s = window.__pxe.summary();
    return {
      dpr: devicePixelRatio,
      canvas: { w: c.width, h: c.height, cssW: r.width, cssH: r.height, left: r.left, top: r.top, ratioW: (r.width * devicePixelRatio) / c.width, ratioH: (r.height * devicePixelRatio) / c.height },
      preview: { w: p.width, h: p.height, cssW: pr.width, cssH: pr.height, left: pr.left, top: pr.top, ratio: (pr.width * devicePixelRatio) / p.width },
      zoom: s.view.zoom,
      p00: window.__pxe.pixelToClient(0, 0),
      p0_31: window.__pxe.pixelToClient(0, 31),
      p31_0: window.__pxe.pixelToClient(31, 0),
    };
  });
  const shot = await page.screenshot();
  const img = decode(shot);
  const W = img.width;
  const ch = img.channels;
  const at = (x, y) => {
    const i = (y * W + x) * ch;
    const r = img.data[i];
    return r < 60 ? 'B' : r > 200 ? 'W' : 'o';
  };
  const d = info.dpr;
  // 편집 캔버스: 세로 줄무늬 영역의 한 행(문서 y=8)과 가로 줄무늬 영역의 한 열(문서 x=8)
  const rowY = Math.round(((info.p00.y + info.p0_31.y) / 2 - (info.p0_31.y - info.p00.y) / 4) * d); // 위쪽 절반 안
  const colX = Math.round(((info.p00.x + info.p31_0.x) / 2) * d);
  const x0 = Math.floor((info.p00.x) * d) - info.zoom;
  const x1 = Math.ceil(info.p31_0.x * d) + info.zoom;
  const rowVals = [];
  for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) rowVals.push(at(x, rowY));
  const y0 = Math.ceil((info.p00.y + (info.p0_31.y - info.p00.y) * (17 / 31)) * d);
  const y1 = Math.ceil(info.p0_31.y * d) + info.zoom;
  const colVals = [];
  for (let y = y0; y < Math.min(img.height, y1); y++) colVals.push(at(colX, y));
  const rowRuns = runs(rowVals).filter(([v]) => v !== 'o').map(([, n]) => n);
  const colRuns = runs(colVals).filter(([v]) => v !== 'o').map(([, n]) => n);
  // 맨 끝 구간은 잘릴 수 있으므로 안쪽 구간만 본다
  const inner = (a) => a.slice(1, -1);
  const editRow = inner(rowRuns);
  const editCol = inner(colRuns);
  // 미리보기 캔버스: 기본 배율 2. 위쪽 절반 한 행
  const pv = info.preview;
  const pRowY = Math.round((pv.top + pv.cssH * 0.25) * d);
  const pVals = [];
  for (let x = Math.round(pv.left * d); x < Math.round((pv.left + pv.cssW) * d); x++) pVals.push(at(x, pRowY));
  const previewRow = inner(runs(pVals).filter(([v]) => v !== 'o').map(([, n]) => n));
  const uniform = (a) => a.length > 0 && a.every((n) => n === a[0]);
  return {
    info,
    editRow: { uniform: uniform(editRow), expect: info.zoom, lengths: [...new Set(editRow)], counts: editRow.length, odd: editRow.map((n, i) => [i, n]).filter(([, n]) => n !== info.zoom) },
    editCol: { uniform: uniform(editCol), expect: info.zoom, lengths: [...new Set(editCol)], counts: editCol.length, odd: editCol.map((n, i) => [i, n]).filter(([, n]) => n !== info.zoom) },
    previewRow: { uniform: uniform(previewRow), lengths: [...new Set(previewRow)], counts: previewRow.length },
  };
}
