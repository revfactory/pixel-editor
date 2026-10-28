// 색 문자열 ↔ RGBA 변환(algorithms.md 16절). 잘못된 입력은 예외 대신 null을 돌려주고 UI가 오류를 표시한다.
import type { ColorApi, HexColor, RGBA } from './types';

const HEX_DIGITS = /^[0-9a-fA-F]+$/;

function hexByte(text: string): number {
  return parseInt(text, 16);
}

function parseHex(text: string): RGBA | null {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  if (!s.startsWith('#')) return null;
  const body = s.slice(1);
  if (!HEX_DIGITS.test(body)) return null;
  if (body.length === 3) {
    // '#0F8'의 각 자리는 같은 숫자 두 개로 늘린다(0 → 00, F → FF, 8 → 88)
    return {
      r: hexByte(body[0] + body[0]),
      g: hexByte(body[1] + body[1]),
      b: hexByte(body[2] + body[2]),
      a: 255,
    };
  }
  if (body.length === 6 || body.length === 8) {
    return {
      r: hexByte(body.slice(0, 2)),
      g: hexByte(body.slice(2, 4)),
      b: hexByte(body.slice(4, 6)),
      a: body.length === 8 ? hexByte(body.slice(6, 8)) : 255,
    };
  }
  return null;
}

/** 계약 밖 값(소수, 범위 밖, NaN)이 들어와도 항상 두 자리가 되도록 0~255 정수로 맞춘다 */
function byteToHex(v: number): string {
  const n = Number.isFinite(v) ? Math.min(255, Math.max(0, Math.round(v))) : 0;
  return n.toString(16).padStart(2, '0');
}

function toHex(c: RGBA): HexColor {
  const alpha = byteToHex(c.a);
  const rgb = `${byteToHex(c.r)}${byteToHex(c.g)}${byteToHex(c.b)}`;
  return alpha === 'ff' ? `#${rgb}` : `#${rgb}${alpha}`;
}

function equals(a: RGBA, b: RGBA): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
}

export const colorApi: ColorApi = { parseHex, toHex, equals };
