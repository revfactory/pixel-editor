import { documentApi } from './document';
import type { CompositeApi, PixelBuffer, PixelDocument } from './types';

function blendOver(dst: PixelBuffer, src: PixelBuffer, opacity: number): void {
  if (dst.width !== src.width || dst.height !== src.height) {
    throw new Error(`합성할 버퍼 크기가 다릅니다(${dst.width}×${dst.height}, ${src.width}×${src.height}).`);
  }
  // NaN·0 이하는 아무것도 섞지 않는다. 1을 넘는 값은 알파가 1을 넘지 않게 자른다
  if (!(opacity > 0)) return;
  const op = Math.min(opacity, 1);
  const d = dst.data;
  const s = src.data;
  for (let i = 0; i < d.length; i += 4) {
    const sa = s[i + 3];
    const da = d[i + 3];
    if (sa === 0) {
      // srcA가 0이면 공식 결과는 dst 그대로이고, dst 알파도 0이면 (0,0,0,0)이다
      if (da === 0) {
        d[i] = 0;
        d[i + 1] = 0;
        d[i + 2] = 0;
      }
      continue;
    }
    // 계약·algorithms.md 13절의 계산 순서를 그대로 따른다(부동소수 오차로 반올림 경계 값이 달라지지 않게)
    const srcA = (sa / 255) * op;
    const dstA = da / 255;
    const inv = 1 - srcA;
    // srcA > 0이므로 outA도 0보다 크다. outA가 0인 경우는 위 sa === 0 분기에서 끝났다
    const outA = srcA + dstA * inv;
    // Uint8ClampedArray 대입은 .5를 짝수 쪽으로 반올림하므로 Math.round를 먼저 적용한다
    d[i] = Math.round((s[i] * srcA + d[i] * dstA * inv) / outA);
    d[i + 1] = Math.round((s[i + 1] * srcA + d[i + 1] * dstA * inv) / outA);
    d[i + 2] = Math.round((s[i + 2] * srcA + d[i + 2] * dstA * inv) / outA);
    d[i + 3] = Math.round(outA * 255);
  }
}

function compositeFrame(doc: PixelDocument, frameIndex: number): PixelBuffer {
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= doc.frames.length) {
    throw new Error(`프레임 인덱스 ${frameIndex}는 0~${doc.frames.length - 1} 범위를 벗어납니다.`);
  }
  const frameId = doc.frames[frameIndex].id;
  const out: PixelBuffer = { width: doc.width, height: doc.height, data: new Uint8ClampedArray(doc.width * doc.height * 4) };
  // layers[0]이 맨 아래이므로 배열 순서대로 위에 쌓는다
  for (const layer of doc.layers) {
    if (!layer.visible || !(layer.opacity > 0)) continue;
    blendOver(out, documentApi.getCel(doc, layer.id, frameId), layer.opacity);
  }
  return out;
}

export const compositeApi: CompositeApi = { compositeFrame, blendOver };
