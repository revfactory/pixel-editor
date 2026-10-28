// 어니언 스킨: 현재 프레임 앞뒤 프레임의 합성 결과를 틴트한 버퍼 목록.
// 렌더러만 쓴다. 셀 데이터와 내보내기 결과에 들어가지 않도록 문서를 읽기만 하고 새 버퍼를 만든다.
// DOM을 쓰지 않는다(Node 환경 Vitest로 검사한다).
import { compositeApi } from '../core/composite';
import type { OnionSkinSettings, PixelBuffer, PixelDocument, RGBA } from '../core/types';
import { ONION_TINT_AFTER, ONION_TINT_BEFORE } from './types';
import type { OnionApi, OnionLayer } from './types';

/** 계약(OnionSkinSettings 주석)의 장 수 범위. 상태가 범위를 벗어나도 프레임을 지나치게 많이 합성하지 않게 자른다 */
const MAX_SIDE_FRAMES = 3;

function clampCount(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_SIDE_FRAMES, Math.floor(n));
}

function clampOpacity(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, v);
}

/**
 * 합성 결과를 틴트한 새 버퍼. 알파가 0보다 큰 화소는 틴트 RGB + 원래 알파, 알파 0인 화소는 (0,0,0,0).
 * 원래 알파를 남겨 반투명 화소가 어니언 스킨에서도 반투명으로 보이게 한다.
 */
function tint(src: PixelBuffer, color: RGBA): PixelBuffer {
  const out: PixelBuffer = { width: src.width, height: src.height, data: new Uint8ClampedArray(src.data.length) };
  const s = src.data;
  const d = out.data;
  for (let i = 0; i < s.length; i += 4) {
    const a = s[i + 3];
    if (a === 0) continue;
    d[i] = color.r;
    d[i + 1] = color.g;
    d[i + 2] = color.b;
    d[i + 3] = a;
  }
  return out;
}

function layerFor(doc: PixelDocument, frameIndex: number, side: 'before' | 'after', distance: number, opacity: number): OnionLayer {
  const tintColor = side === 'before' ? ONION_TINT_BEFORE : ONION_TINT_AFTER;
  return {
    frameIndex,
    side,
    buffer: tint(compositeApi.compositeFrame(doc, frameIndex), tintColor),
    opacity: opacity / distance,
  };
}

function build(doc: PixelDocument, frameIndex: number, settings: OnionSkinSettings): OnionLayer[] {
  if (!settings.enabled) return [];
  const count = doc.frames.length;
  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= count) {
    throw new Error(`프레임 인덱스 ${frameIndex}는 0~${count - 1} 범위를 벗어납니다.`);
  }
  const before = clampCount(settings.before);
  const after = clampCount(settings.after);
  const opacity = clampOpacity(settings.opacity);
  const out: OnionLayer[] = [];
  // 먼 프레임부터 넣어 가까운 프레임이 위에 그려지게 한다. 같은 거리면 이전 프레임을 먼저 넣는다.
  // 처음·끝을 넘어 돌지 않는다(결정 D18): 첫 프레임 편집 때 마지막 프레임이 겹치면 혼란스럽다
  for (let k = Math.max(before, after); k >= 1; k--) {
    if (k <= before && frameIndex - k >= 0) out.push(layerFor(doc, frameIndex - k, 'before', k, opacity));
    if (k <= after && frameIndex + k < count) out.push(layerFor(doc, frameIndex + k, 'after', k, opacity));
  }
  return out;
}

export const onionApi: OnionApi = { build };
