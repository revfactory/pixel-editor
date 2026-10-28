import { it } from 'vitest';
import { ZOOM_LEVELS } from '../../src/core/types';
import { viewportApi as vp } from '../../src/render/viewport';
function rng(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
it('debug', () => {
  const m = { left: 12.5, top: 48.3, cssWidth: 801, cssHeight: 557, deviceWidth: 1001, deviceHeight: 696 };
  // 같은 경로로 재현
  const v = { zoom: 2, panX: 0, panY: 0, showGrid: true };
  let fails = 0, total = 0;
  for (let pan = -50; pan <= 50; pan++) for (let y = 0; y < 32; y++) {
    const vv = { ...v, panY: pan };
    const l = vp.layout(vv, 32, 32, m);
    const a = vp.pixelToClient(0, y, l, m);
    const dy = (a.y - m.top) * m.deviceHeight / m.cssHeight;
    const v2 = vp.zoomAt(vv, 1, a.x, a.y, 32, 32, m);
    const l2 = vp.layout(v2, 32, 32, m);
    const p = vp.clientToPixel(a.x, a.y, l2, m);
    total++;
    if (p.y !== y) { fails++; if (fails <= 5) console.log({ pan, y, originY: l.originY, dTrue: l.originY + (y + 0.5) * 2, dy, newPan: v2.panY, newOrigin: l2.originY, rel: dy - l2.originY, got: p.y }); }
  }
  console.log('2->1 fails', fails, '/', total);
  // 모든 쌍 실패 수 집계 (비율별)
  const MS = [
    { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 400, deviceHeight: 300 },
    m,
    { left: 10, top: 20, cssWidth: 400, cssHeight: 300, deviceWidth: 800, deviceHeight: 600 },
    { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 500, deviceHeight: 375 },
  ];
  for (const mm of MS) {
    const byPair: Record<string, number> = {};
    for (const z of ZOOM_LEVELS) for (const z2 of ZOOM_LEVELS) for (let pan = -20; pan <= 20; pan++) for (let x = 0; x < 32; x++) {
      const vv = { zoom: z, panX: pan, panY: pan, showGrid: true };
      const l = vp.layout(vv, 32, 32, mm);
      const a = vp.pixelToClient(x, x, l, mm);
      const l2 = vp.layout(vp.zoomAt(vv, z2, a.x, a.y, 32, 32, mm), 32, 32, mm);
      const p = vp.clientToPixel(a.x, a.y, l2, mm);
      if (p.x !== x || p.y !== x) byPair[`${z}->${z2}`] = (byPair[`${z}->${z2}`] ?? 0) + 1;
    }
    console.log(JSON.stringify(mm), JSON.stringify(byPair));
  }
});
