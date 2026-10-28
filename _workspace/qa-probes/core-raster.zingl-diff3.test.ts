// QA 확인용(core-raster 1회차): 너비·높이 3 이상에서 원본 Zingl(`<` 판)과 구현이 다른 크기와 그 차이가 빈 행을 메우는 것인지 확인
import { it, expect } from 'vitest';
import { rasterApi } from '../../src/core/raster';

function zingl(x0: number, y0: number, x1: number, y1: number): Set<string> {
  const out = new Set<string>();
  const sp = (x: number, y: number): void => { out.add(`${x},${y}`); };
  let a = Math.abs(x1 - x0); const b = Math.abs(y1 - y0); let b1 = b & 1;
  let dx = 4 * (1 - a) * b * b; let dy = 4 * (b1 + 1) * a * a; let err = dx + dy + b1 * a * a;
  y0 += Math.floor((b + 1) / 2); y1 = y0 - b1; a *= 8 * a; b1 = 8 * b * b;
  do {
    sp(x1, y0); sp(x0, y0); sp(x0, y1); sp(x1, y1);
    const e2 = 2 * err;
    if (e2 <= dy) { y0++; y1--; dy += a; err += dy; }
    if (e2 >= dx || 2 * err > dy) { x0++; x1--; dx += b1; err += dx; }
  } while (x0 <= x1);
  while (y0 - y1 < b) { sp(x0 - 1, y0); sp(x1 + 1, y0++); sp(x0 - 1, y1); sp(x1 + 1, y1--); }
  return out;
}

it('3 이상 크기 차이', () => {
  const rows: string[] = [];
  let refEmptyRow = 0;
  for (let w = 3; w <= 64; w++) for (let h = 3; h <= 64; h++) {
    const mine = new Set(rasterApi.ellipse({ x: 0, y: 0 }, { x: w - 1, y: h - 1 }, false).map((p) => `${p.x},${p.y}`));
    const ref = new Set([...zingl(0, 0, w - 1, h - 1)].filter((s) => { const [x, y] = s.split(',').map(Number); return x >= 0 && y >= 0 && x < w && y < h; }));
    const extra = [...mine].filter((s) => !ref.has(s));
    const missing = [...ref].filter((s) => !mine.has(s));
    if (extra.length || missing.length) {
      rows.push(`${w}x${h} +${extra.length}[${extra.slice(0, 6).join(' ')}] -${missing.length}`);
      for (let y = 0; y < h; y++) if (![...ref].some((s) => Number(s.split(',')[1]) === y)) { refEmptyRow++; break; }
    }
  }
  console.log('3 이상 다른 크기', rows.length, '그중 원본에 빈 행이 있는 크기', refEmptyRow, rows.slice(0, 20));
  expect(true).toBe(true);
});
