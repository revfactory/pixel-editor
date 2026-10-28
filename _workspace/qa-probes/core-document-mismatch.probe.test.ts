// QA 확인용: blendOver 결과와 정확한 유리수 계산의 불일치를 채널·불투명도별로 집계한다.
import { it } from 'vitest';
import { compositeApi } from '../../src/core/composite';
import type { PixelBuffer, RGBA } from '../../src/core/types';

const buf1 = (c: RGBA): PixelBuffer => ({ width: 1, height: 1, data: new Uint8ClampedArray([c.r, c.g, c.b, c.a]) });
type Q = { n: bigint; d: bigint };
const q = (n: bigint, d: bigint): Q => ({ n, d });
const add = (a: Q, b: Q): Q => q(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Q, b: Q): Q => q(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Q, b: Q): Q => q(a.n * b.n, a.d * b.d);
const div = (a: Q, b: Q): Q => q(a.n * b.d, a.d * b.n);
const rnd = (a: Q): number => Number((2n * a.n + a.d) / (2n * a.d));

it('불일치 집계', () => {
  const stat = new Map<string, number>();
  let total = 0;
  let diffMax = 0;
  for (let op = 1; op <= 100; op++) {
    for (let sa = 1; sa <= 255; sa += 1) for (const da of [0, 64, 100, 128, 200, 255]) for (const sc of [0, 255]) {
      const src: RGBA = { r: sc, g: 0, b: 0, a: sa };
      const dst: RGBA = { r: 255 - sc, g: 0, b: 0, a: da };
      const d = buf1(dst);
      compositeApi.blendOver(d, buf1(src), op / 100);
      const srcA = q(BigInt(sa) * BigInt(op), 25500n);
      const dstA = q(BigInt(da), 255n);
      const inv = sub(q(1n, 1n), srcA);
      const outA = add(srcA, mul(dstA, inv));
      const r = rnd(div(add(mul(q(BigInt(sc), 1n), srcA), mul(mul(q(BigInt(255 - sc), 1n), dstA), inv)), outA));
      const a = rnd(mul(outA, q(255n, 1n)));
      total++;
      if (d.data[0] !== r) { stat.set(`R op${op}`, (stat.get(`R op${op}`) ?? 0) + 1); diffMax = Math.max(diffMax, Math.abs(d.data[0] - r)); }
      if (d.data[3] !== a) { stat.set(`A op${op}`, (stat.get(`A op${op}`) ?? 0) + 1); diffMax = Math.max(diffMax, Math.abs(d.data[3] - a)); }
    }
  }
  const n = [...stat.values()].reduce((x, y) => x + y, 0);
  console.log(`총 ${total}건 중 채널 불일치 ${n}건, 최대 차이 ${diffMax}`);
  console.log([...stat.entries()].slice(0, 30).map(([k, v]) => `${k}:${v}`).join(' '));
});
