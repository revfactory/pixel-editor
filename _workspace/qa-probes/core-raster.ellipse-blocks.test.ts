// QA 확인용(core-raster 1회차): 너비·높이 5 이상 타원에서 2×2 덩어리(두꺼운 테두리)가 생기는 크기와 모양
import { it, expect } from 'vitest';
import { rasterApi } from '../../src/core/raster';

function draw(w: number, h: number): string[] {
  const g = Array.from({ length: h }, () => Array<string>(w).fill('.'));
  for (const p of rasterApi.ellipse({ x: 0, y: 0 }, { x: w - 1, y: h - 1 }, false)) g[p.y][p.x] = '#';
  return g.map((r) => r.join(''));
}
function blocks(w: number, h: number): number {
  const g = draw(w, h);
  let n = 0;
  for (let y = 0; y + 1 < h; y++)
    for (let x = 0; x + 1 < w; x++)
      if (g[y][x] === '#' && g[y][x + 1] === '#' && g[y + 1][x] === '#' && g[y + 1][x + 1] === '#') n++;
  return n;
}

it('5 이상 크기의 2×2 덩어리', () => {
  const list: string[] = [];
  for (let w = 5; w <= 64; w++) for (let h = 5; h <= 64; h++) if (blocks(w, h)) list.push(`${w}x${h}:${blocks(w, h)}`);
  console.log('5 이상에서 2×2 덩어리 크기 수', list.length, list.slice(0, 40));
  console.log('4x10\n' + draw(4, 10).join('\n'));
  console.log('10x4\n' + draw(10, 4).join('\n'));
  if (list.length) {
    const [w, h] = list[0].split(':')[0].split('x').map(Number);
    console.log(`${w}x${h}\n` + draw(w, h).join('\n'));
  }
  expect(true).toBe(true);
});
