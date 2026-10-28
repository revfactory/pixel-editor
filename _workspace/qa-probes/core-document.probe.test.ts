// QA 확인용 테스트(core-document 1회차). 소스를 고치지 않고 경계 동작과 계약 공식을 직접 확인한다.
import { describe, expect, it } from 'vitest';
import { compositeApi } from '../../src/core/composite';
import { documentApi } from '../../src/core/document';
import { DEFAULT_PALETTE } from '../../src/core/types';
import type { PixelBuffer, RGBA } from '../../src/core/types';

function buf1(c: RGBA): PixelBuffer {
  return { width: 1, height: 1, data: new Uint8ClampedArray([c.r, c.g, c.b, c.a]) };
}
function px(b: PixelBuffer, x = 0, y = 0): number[] {
  const i = (y * b.width + x) * 4;
  return [b.data[i], b.data[i + 1], b.data[i + 2], b.data[i + 3]];
}

// 유리수(BigInt 분수)로 계약 공식을 정확히 계산한 뒤 반올림(half-up)한다. 부동소수 계산과 독립된 기준값이다.
type Q = { n: bigint; d: bigint };
const q = (n: bigint, d: bigint): Q => ({ n, d });
const add = (a: Q, b: Q): Q => q(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Q, b: Q): Q => q(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Q, b: Q): Q => q(a.n * b.n, a.d * b.d);
const div = (a: Q, b: Q): Q => q(a.n * b.d, a.d * b.n);
// floor(x + 1/2) = floor((2n + d) / 2d), n·d ≥ 0
const roundHalfUp = (a: Q): number => Number((2n * a.n + a.d) / (2n * a.d));

function exactBlend(dst: RGBA, src: RGBA, opPercent: number): number[] {
  const one = q(1n, 1n);
  const srcA = q(BigInt(src.a) * BigInt(opPercent), 255n * 100n);
  const dstA = q(BigInt(dst.a), 255n);
  const inv = sub(one, srcA);
  const outA = add(srcA, mul(dstA, inv));
  if (outA.n === 0n) return [0, 0, 0, 0];
  const ch = (s: number, d: number) =>
    roundHalfUp(div(add(mul(q(BigInt(s), 1n), srcA), mul(mul(q(BigInt(d), 1n), dstA), inv)), outA));
  return [ch(src.r, dst.r), ch(src.g, dst.g), ch(src.b, dst.b), roundHalfUp(mul(outA, q(255n, 1n)))];
}

describe('core-document QA 확인', () => {
  it('blendOver가 계약 공식(정확한 유리수 계산 + half-up 반올림)과 맞는지 표본 전수 비교', () => {
    const alphas = [0, 1, 2, 64, 127, 128, 200, 254, 255];
    const chans = [0, 1, 127, 128, 253, 255];
    const ops = [1, 5, 10, 25, 33, 35, 49, 50, 51, 66, 75, 99, 100];
    let total = 0;
    const mismatches: string[] = [];
    for (const op of ops) {
      for (const sa of alphas) for (const da of alphas) for (const sc of chans) for (const dc of chans) {
        const src: RGBA = { r: sc, g: 255 - sc, b: sc, a: sa };
        const dst: RGBA = { r: dc, g: dc, b: 255 - dc, a: da };
        const d = buf1(dst);
        compositeApi.blendOver(d, buf1(src), op / 100);
        const want = exactBlend(dst, src, op);
        total++;
        const got = px(d);
        if (got.join() !== want.join()) {
          mismatches.push(`op ${op}% src(${src.r},${src.g},${src.b},${src.a}) dst(${dst.r},${dst.g},${dst.b},${dst.a}) got ${got} want ${want}`);
        }
      }
    }
    console.log(`blendOver 비교 ${total}건, 불일치 ${mismatches.length}건`);
    if (mismatches.length > 0) console.log(mismatches.slice(0, 15).join('\n'));
    // 불일치가 있으면 아래에서 수치를 보고 판단한다(여기서는 기록만)
    expect(total).toBeGreaterThan(0);
  });

  it('결과 알파가 반올림으로 0이 되면 RGB가 남는지 확인', () => {
    const d = buf1({ r: 0, g: 0, b: 0, a: 0 });
    compositeApi.blendOver(d, buf1({ r: 255, g: 10, b: 20, a: 1 }), 0.49);
    console.log('알파 1 화소를 불투명도 49%로 빈 바탕에 합성:', px(d));
    const doc = documentApi.create({ width: 1, height: 1 });
    documentApi.celAt(doc, 0, 0).data.set([255, 10, 20, 1]);
    doc.layers[0].opacity = 0.49;
    console.log('compositeFrame 결과:', px(compositeApi.compositeFrame(doc, 0)));
  });

  it('compositeFrame은 호출마다 새 버퍼를 돌려주고 셀 버퍼를 돌려주지 않는다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const a = compositeApi.compositeFrame(doc, 0);
    const b = compositeApi.compositeFrame(doc, 0);
    expect(a.data).not.toBe(b.data);
    expect(a.data).not.toBe(documentApi.celAt(doc, 0, 0).data);
    // 레이어 하나, opacity 1이어도 결과를 고쳤을 때 셀이 바뀌면 안 된다
    a.data[3] = 255;
    expect(documentApi.celAt(doc, 0, 0).data[3]).toBe(0);
  });

  it('불투명도 1 초과는 1처럼, NaN은 건너뛴다', () => {
    const doc = documentApi.create({ width: 1, height: 1 });
    doc.layers.push(documentApi.makeLayer(doc, '위'));
    documentApi.celAt(doc, 0, 0).data.set([0, 0, 255, 255]);
    documentApi.celAt(doc, 1, 0).data.set([255, 0, 0, 128]);
    doc.layers[1].opacity = 1;
    const ref = px(compositeApi.compositeFrame(doc, 0));
    doc.layers[1].opacity = 3;
    expect(px(compositeApi.compositeFrame(doc, 0))).toEqual(ref);
    doc.layers[1].opacity = Number.NaN;
    expect(px(compositeApi.compositeFrame(doc, 0))).toEqual([0, 0, 255, 255]);
    expect(documentApi.validate(doc).length).toBe(1);
  });

  it('validate는 이상한 문서에서도 던지지 않고 문장을 돌려준다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const weird = { ...doc, width: Number.NaN };
    expect(() => documentApi.validate(weird)).not.toThrow();
    console.log('NaN 너비 문서 validate:', documentApi.validate(weird));
  });

  it('두 문서를 만들면 프레임·레이어·팔레트 객체를 공유하지 않는다', () => {
    const a = documentApi.create({ width: 2, height: 2 });
    const b = documentApi.create({ width: 2, height: 2 });
    expect(a.frames[0]).not.toBe(b.frames[0]);
    expect(a.layers[0]).not.toBe(b.layers[0]);
    expect(a.palette[0]).not.toBe(b.palette[0]);
    expect(a.palette).toEqual([...DEFAULT_PALETTE]);
  });

  it('합성 속도: 64×64 3레이어, 512×512 10레이어', () => {
    const run = (size: number, layers: number) => {
      const doc = documentApi.create({ width: size, height: size });
      for (let i = 1; i < layers; i++) doc.layers.push(documentApi.makeLayer(doc, `L${i}`));
      for (const l of doc.layers) {
        const d = documentApi.getCel(doc, l.id, 'f1').data;
        for (let i = 0; i < d.length; i += 4) { d[i] = 200; d[i + 3] = 255; }
      }
      const t0 = performance.now();
      const n = 5;
      for (let k = 0; k < n; k++) compositeApi.compositeFrame(doc, 0);
      return (performance.now() - t0) / n;
    };
    console.log(`64×64×3: ${run(64, 3).toFixed(2)}ms, 512×512×10: ${run(512, 10).toFixed(2)}ms`);
  });
});
