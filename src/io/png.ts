// PNG 인코딩·디코딩(io-png). DOM·캔버스를 쓰지 않는다.
// 인코딩은 에디터의 RGBA 버퍼를 그대로 8비트 RGBA PNG로 쓴다. 캔버스를 거치면 알파 premultiply로
// 반투명 화소의 RGB가 바뀌기 때문이다(pixel-art-domain 1절).
import { decode as fastPngDecode, encode as fastPngEncode } from 'fast-png';
import type { DecodedPng } from 'fast-png';
import type { PixelBuffer } from '../core/types';
import type { PngApi } from './types';

const SIGNATURE: readonly number[] = [137, 80, 78, 71, 13, 10, 26, 10];

// IHDR 색 형식 번호(PNG 명세 11.2.2)
const COLOR_GRAY = 0;
const COLOR_RGB = 2;
const COLOR_INDEXED = 3;
const COLOR_GRAY_ALPHA = 4;
const COLOR_RGBA = 6;

/** 색 형식마다 허용되는 비트 깊이와 채널 수(PNG 명세 표 11.1) */
const COLOR_TYPES: ReadonlyMap<number, { readonly channels: number; readonly depths: readonly number[] }> = new Map([
  [COLOR_GRAY, { channels: 1, depths: [1, 2, 4, 8, 16] }],
  [COLOR_RGB, { channels: 3, depths: [8, 16] }],
  [COLOR_INDEXED, { channels: 1, depths: [1, 2, 4, 8] }],
  [COLOR_GRAY_ALPHA, { channels: 2, depths: [8, 16] }],
  [COLOR_RGBA, { channels: 4, depths: [8, 16] }],
]);

interface PngHeader {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colorType: number;
  readonly interlace: number;
}

function fail(reason: string, cause?: unknown): Error {
  return cause === undefined
    ? new Error(`PNG를 읽을 수 없습니다: ${reason}`)
    : new Error(`PNG를 읽을 수 없습니다: ${reason}`, { cause });
}

function readU32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

/**
 * 서명과 첫 청크(IHDR)를 직접 읽는다. fast-png 결과에는 색 형식 번호가 없어서,
 * 회색과 인덱스 색(둘 다 채널 1)을 PLTE 유무로 짐작하지 않고 IHDR 값으로 구분하기 위해서다.
 */
function readHeader(bytes: Uint8Array): PngHeader {
  // 서명 8 + 길이 4 + 이름 4 + IHDR 본문 13 + CRC 4
  if (bytes.length < 33) throw fail(`길이가 ${bytes.length}바이트라 PNG 머리글을 담을 수 없습니다`);
  for (let i = 0; i < SIGNATURE.length; i++) {
    if (bytes[i] !== SIGNATURE[i]) throw fail('PNG 서명이 없습니다');
  }
  const ihdrName = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (ihdrName !== 'IHDR' || readU32(bytes, 8) !== 13) throw fail('첫 청크가 IHDR이 아닙니다');
  const header: PngHeader = {
    width: readU32(bytes, 16),
    height: readU32(bytes, 20),
    depth: bytes[24],
    colorType: bytes[25],
    interlace: bytes[28],
  };
  if (header.width === 0 || header.height === 0) throw fail(`크기가 ${header.width}×${header.height}입니다`);
  const info = COLOR_TYPES.get(header.colorType);
  if (info === undefined) throw fail(`알 수 없는 색 형식 ${header.colorType}`);
  if (!info.depths.includes(header.depth)) {
    throw fail(`색 형식 ${header.colorType}에 쓸 수 없는 비트 깊이 ${header.depth}`);
  }
  // fast-png는 비트 깊이 8 미만 인터레이스 자료를 화소 단위로 펼치지 못한다. 틀린 화소를 돌려주지 않게 미리 거절한다
  if (header.interlace === 1 && header.depth < 8) {
    throw fail(`비트 깊이 ${header.depth}의 인터레이스(Adam7) PNG는 지원하지 않습니다`);
  }
  return header;
}

/**
 * 화소별 원래 표본 값을 행 우선·채널 순으로 펼친다.
 * 비트 깊이 8 미만은 행마다 바이트 경계로 채워진 묶음 자료라서 화소 단위로 꺼낸다(채널 1만 가능).
 */
function rawSamples(png: DecodedPng, header: PngHeader, channels: number): ArrayLike<number> {
  const { width, height, depth } = header;
  const data = png.data;
  if (depth >= 8) {
    const expected = width * height * channels;
    if (data.length !== expected) throw fail(`화소 자료 길이 ${data.length}가 ${expected}와 다릅니다`);
    return data;
  }
  const rowBytes = Math.ceil((width * depth) / 8);
  if (data.length !== rowBytes * height) {
    throw fail(`화소 자료 길이 ${data.length}가 ${rowBytes * height}와 다릅니다`);
  }
  const mask = (1 << depth) - 1;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const bit = x * depth;
      const byte = data[rowStart + (bit >> 3)];
      // 한 바이트 안에서는 왼쪽 화소가 상위 비트에 있다
      out[y * width + x] = (byte >> (8 - depth - (bit & 7))) & mask;
    }
  }
  return out;
}

/** 원래 표본 값을 8비트로 바꾸는 함수. 16비트는 상위 8비트, 8비트 미만 회색은 0~255로 늘린다 */
function to8bit(depth: number): (v: number) => number {
  if (depth === 16) return (v) => v >>> 8;
  if (depth === 8) return (v) => v;
  // 1비트 ×255, 2비트 ×85, 4비트 ×17: 최댓값이 정확히 255가 된다
  const factor = 255 / ((1 << depth) - 1);
  return (v) => v * factor;
}

function toRgba(png: DecodedPng, header: PngHeader): PixelBuffer {
  const { width, height, depth, colorType } = header;
  const info = COLOR_TYPES.get(colorType);
  if (info === undefined) throw fail(`알 수 없는 색 형식 ${colorType}`);
  const channels = info.channels;
  if (png.width !== width || png.height !== height || png.channels !== channels || png.depth !== depth) {
    throw fail('머리글과 디코딩 결과가 다릅니다');
  }
  const samples = rawSamples(png, header, channels);
  const out = new Uint8ClampedArray(width * height * 4);
  const count = width * height;

  if (colorType === COLOR_INDEXED) {
    const palette = png.palette;
    if (palette === undefined || palette.length === 0) throw fail('인덱스 색 PNG에 PLTE 청크가 없습니다');
    for (let p = 0; p < count; p++) {
      const index = samples[p];
      const entry = palette[index];
      if (entry === undefined) throw fail(`색 번호 ${index}가 팔레트 크기 ${palette.length}를 넘습니다`);
      const o = p * 4;
      out[o] = entry[0];
      out[o + 1] = entry[1];
      out[o + 2] = entry[2];
      // tRNS가 있으면 fast-png가 팔레트 항목 끝에 알파를 붙여 준다
      out[o + 3] = entry.length >= 4 ? entry[3] : 255;
    }
    return { width, height, data: out };
  }

  const scale = to8bit(depth);
  // 회색·RGB의 tRNS는 "이 표본 값과 같은 화소는 완전 투명"이라는 뜻이다(PNG 명세 11.3.2.1). 원래 표본 값으로 비교한다
  const key = png.transparency;

  if (colorType === COLOR_GRAY || colorType === COLOR_GRAY_ALPHA) {
    const hasAlpha = colorType === COLOR_GRAY_ALPHA;
    const keyGray = !hasAlpha && key !== undefined && key.length >= 1 ? key[0] : -1;
    for (let p = 0; p < count; p++) {
      const s = p * channels;
      const raw = samples[s];
      const g = scale(raw);
      const o = p * 4;
      out[o] = g;
      out[o + 1] = g;
      out[o + 2] = g;
      out[o + 3] = hasAlpha ? scale(samples[s + 1]) : raw === keyGray ? 0 : 255;
    }
    return { width, height, data: out };
  }

  // RGB, RGBA
  const hasAlpha = colorType === COLOR_RGBA;
  const useKey = !hasAlpha && key !== undefined && key.length >= 3;
  const kr = useKey ? key[0] : -1;
  const kg = useKey ? key[1] : -1;
  const kb = useKey ? key[2] : -1;
  for (let p = 0; p < count; p++) {
    const s = p * channels;
    const r = samples[s];
    const g = samples[s + 1];
    const b = samples[s + 2];
    const o = p * 4;
    out[o] = scale(r);
    out[o + 1] = scale(g);
    out[o + 2] = scale(b);
    if (hasAlpha) out[o + 3] = scale(samples[s + 3]);
    else out[o + 3] = r === kr && g === kg && b === kb ? 0 : 255;
  }
  return { width, height, data: out };
}

function encode(buf: PixelBuffer): Uint8Array {
  const { width, height, data } = buf;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`PNG로 쓸 수 없는 크기 ${width}×${height}`);
  }
  if (data.length !== width * height * 4) {
    throw new RangeError(`RGBA 자료 길이 ${data.length}가 ${width}×${height}×4와 다릅니다`);
  }
  // text·palette를 넘기지 않으므로 청크는 IHDR, IDAT, IEND만 나온다(색 보정 청크가 들어가면 엔진에서 팔레트 색이 바뀐다)
  const bytes = fastPngEncode({ width, height, data, channels: 4, depth: 8 });
  // fast-png는 내부 버퍼 앞부분을 가리키는 보기를 돌려준다. 받는 쪽이 .buffer를 그대로 써도 남는 바이트가 섞이지 않게 맞춘다
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
}

function decode(bytes: Uint8Array): PixelBuffer {
  const header = readHeader(bytes);
  let png: DecodedPng;
  try {
    // CRC를 확인해 깨진 프로젝트 파일의 셀을 조용히 틀린 화소로 읽지 않게 한다
    png = fastPngDecode(bytes, { checkCrc: true });
  } catch (err) {
    throw fail(err instanceof Error ? err.message : String(err), err);
  }
  return toRgba(png, header);
}

export const pngApi: PngApi = { encode, decode };
