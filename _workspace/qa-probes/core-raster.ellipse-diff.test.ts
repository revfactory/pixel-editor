// QA 확인용(core-raster 1회차): 원본 Zingl `<` 판과 구현(`<=`)의 차이가 2열·2행 상자 밖에도 있는지, 그 모양이 어떤지 본다
import { it, expect } from 'vitest';
import { rasterApi } from '../../src/core/raster';

function draw(w: number, h: number): string[] {
  const g = Array.from({ length: h }, () => Array<string>(w).fill('.'));
  for (const p of rasterApi.ellipse({ x: 0, y: 0 }, { x: w - 1, y: h - 1 }, false)) g[p.y][p.x] = '#';
  return g.map((r) => r.join(''));
}

it('모양 표본과 2×2 덩어리 수', () => {
  const blocks: string[] = [];
  for (let w = 3; w <= 64; w++)
    for (let h = 3; h <= 64; h++) {
      const g = draw(w, h);
      let n = 0;
      for (let y = 0; y + 1 < h; y++)
        for (let x = 0; x + 1 < w; x++)
          if (g[y][x] === '#' && g[y][x + 1] === '#' && g[y + 1][x] === '#' && g[y + 1][x + 1] === '#') n++;
      if (n) blocks.push(`${w}x${h}:${n}`);
    }
  console.log('2×2 덩어리가 있는 3 이상 크기', blocks.length, blocks.slice(0, 30));
  for (const [w, h] of [[2, 5], [5, 2], [3, 7], [7, 3], [16, 3], [3, 16], [10, 10], [32, 20], [24, 30]]) {
    console.log(`${w}x${h}\n` + draw(w, h).join('\n'));
  }
  expect(true).toBe(true);
});
