import { it } from 'vitest';
import { viewportApi as vp } from '../../src/render/viewport';
it('R125에서 2→1 재현 사례 찾기', () => {
  const m = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 500, deviceHeight: 375 };
  const out: string[] = [];
  for (let pan = -20; pan <= 20 && out.length < 4; pan++) {
    const v = { zoom: 2, panX: pan, panY: pan, showGrid: true };
    const l = vp.layout(v, 32, 32, m);
    for (let x = 0; x < 32 && out.length < 4; x++) {
      const a = vp.pixelToClient(x, x, l, m);
      const v1 = vp.zoomAt(v, 1, a.x, a.y, 32, 32, m);
      const p0 = vp.clientToPixel(a.x, a.y, vp.layout(v1, 32, 32, m), m); const p = { x: p0.x, y: p0.y };
      if (p.x !== x || p.y !== x) out.push(`pan=${pan} originX=${l.originX} x=${x} anchor.x=${a.x} d=${(a.x - m.left) * 500 / 400} → v1=${JSON.stringify(v1)} origin1=${vp.layout(v1, 32, 32, m).originX} got=${JSON.stringify(p)} anchor.y=${a.y} dY=${a.y * 375 / 300} originY=${l.originY}`);
    }
  }
  console.log('\n' + out.join('\n'));
});
