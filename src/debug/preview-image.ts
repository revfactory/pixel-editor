// 미리보기 이미지(훅 버전 2). hook.ts만 쓰는 내부 모듈이다.
// 캔버스로 그려 되읽으면 알파 premultiply로 반투명 화소 색이 바뀌고 Node(헤드리스 대상)에서는 캔버스도 없다.
// 그래서 셀 버퍼를 정수 배율 최근접 확대한 뒤 버퍼 연산으로 배경·격자를 합성하고 io의 PNG 인코더로 만든다.
import { bufferApi } from '../core/buffer';
import { colorApi } from '../core/color';
import { compositeApi } from '../core/composite';
import type { EditorState, PixelBuffer, RGBA } from '../core/types';
import { base64Api } from '../io/base64';
import { pngApi } from '../io/png';
import { CANVAS_COLORS, CHECKER_CELL_PX } from '../render/types';
import { celErrorText } from './pixel-map';
import type { CelResolver } from './pixel-map';
import {
  PREVIEW_IMAGE_COLORS,
  PREVIEW_IMAGE_GAP_PX,
  PREVIEW_IMAGE_HARD_LIMIT,
  PREVIEW_IMAGE_SIZE,
  STRICT_HEX_PATTERN,
} from './types';
import type { PreviewImage, PreviewImageOptions } from './types';

const STRICT_HEX = new RegExp(STRICT_HEX_PATTERN);

/** 격자선 주선 간격(원본 화소). 편집 캔버스 격자와 같은 8칸 */
const MAJOR_EVERY = 8;

/** 계약 상수 색. 상수가 잘못 바뀌면 조용히 투명으로 그리지 않고 바로 알린다 */
function constColor(text: string): RGBA {
  const c = colorApi.parseHex(text);
  if (c === null) throw new Error(`색 상수를 해석할 수 없습니다: ${text}`);
  return c;
}

const CHECKER_A = constColor(CANVAS_COLORS.checkerA);
const CHECKER_B = constColor(CANVAS_COLORS.checkerB);
const GAP_COLOR = constColor(PREVIEW_IMAGE_COLORS.gap);
const GRID_MINOR = constColor(PREVIEW_IMAGE_COLORS.gridMinor);
const GRID_MAJOR = constColor(PREVIEW_IMAGE_COLORS.gridMajor);

type Background = { readonly kind: 'checker' } | { readonly kind: 'transparent' } | { readonly kind: 'color'; readonly color: RGBA };

function isIndex(v: unknown, length: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < length;
}

function describeValue(v: unknown): string {
  return typeof v === 'string' ? `'${v}'` : String(v);
}

function parseFrames(state: EditorState, frame: unknown): number[] {
  const count = state.doc.frames.length;
  if (frame === undefined || frame === null) return [state.activeFrame];
  if (frame === 'all') return Array.from({ length: count }, (_, i) => i);
  if (isIndex(frame, count)) return [frame];
  throw new Error(`frame은 프레임 인덱스 0~${count - 1} 또는 'all'이어야 합니다: ${describeValue(frame)}`);
}

function parseMaxSize(v: unknown): number {
  if (v === undefined || v === null) return PREVIEW_IMAGE_SIZE.default;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < PREVIEW_IMAGE_SIZE.min || v > PREVIEW_IMAGE_SIZE.max) {
    throw new Error(`maxSize는 ${PREVIEW_IMAGE_SIZE.min}~${PREVIEW_IMAGE_SIZE.max} 정수여야 합니다: ${describeValue(v)}`);
  }
  return v;
}

function parseBackground(v: unknown): Background {
  if (v === undefined || v === null || v === 'checker') return { kind: 'checker' };
  if (v === 'transparent') return { kind: 'transparent' };
  const c = typeof v === 'string' && STRICT_HEX.test(v) ? colorApi.parseHex(v) : null;
  if (c === null) {
    throw new Error(`background는 'checker', 'transparent' 또는 '#rrggbb'·'#rrggbbaa' 색이어야 합니다: ${describeValue(v)}`);
  }
  return { kind: 'color', color: c };
}

function parseGrid(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v !== 'boolean') throw new Error(`grid는 true 또는 false여야 합니다: ${describeValue(v)}`);
  return v;
}

function setPixel(d: Uint8ClampedArray, p: number, c: RGBA): void {
  d[p] = c.r;
  d[p + 1] = c.g;
  d[p + 2] = c.b;
  d[p + 3] = c.a;
}

/** 영역 왼쪽 위 기준 체커보드. 미리보기 패널과 같은 두 색·칸 크기 */
function checkerBuffer(width: number, height: number): PixelBuffer {
  const buf = bufferApi.create(width, height);
  const d = buf.data;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const even = (Math.floor(x / CHECKER_CELL_PX) + Math.floor(y / CHECKER_CELL_PX)) % 2 === 0;
      setPixel(d, (y * width + x) * 4, even ? CHECKER_A : CHECKER_B);
    }
  }
  return buf;
}

function solidBuffer(width: number, height: number, c: RGBA): PixelBuffer {
  const buf = bufferApi.create(width, height);
  for (let p = 0; p < buf.data.length; p += 4) setPixel(buf.data, p, c);
  return buf;
}

/**
 * 화소 경계선만 칠한 덮개(나머지는 투명). compositeApi.blendOver로 덮어 계약의 합성 식을 그대로 쓴다.
 * 세로선·가로선이 만나는 점은 둘 중 하나라도 주선이면 주선 색이다
 */
function gridOverlay(width: number, height: number, scale: number): PixelBuffer {
  const buf = bufferApi.create(width, height);
  const d = buf.data;
  for (let y = 0; y < height; y++) {
    const onY = y % scale === 0;
    const majorY = onY && (y / scale) % MAJOR_EVERY === 0;
    for (let x = 0; x < width; x++) {
      const onX = x % scale === 0;
      if (!onX && !onY) continue;
      const major = majorY || (onX && (x / scale) % MAJOR_EVERY === 0);
      setPixel(d, (y * width + x) * 4, major ? GRID_MAJOR : GRID_MINOR);
    }
  }
  return buf;
}

/** 프레임 하나의 영역: 배경 → 확대본 → 격자선 */
function renderFrame(src: PixelBuffer, scale: number, bg: Background, overlay: PixelBuffer | null): PixelBuffer {
  // scaleNearest는 새 버퍼를 만들므로 원본 셀은 바뀌지 않는다
  const scaled = bufferApi.scaleNearest(src, scale);
  let region: PixelBuffer;
  if (bg.kind === 'transparent') {
    region = scaled;
  } else {
    region = bg.kind === 'checker' ? checkerBuffer(scaled.width, scaled.height) : solidBuffer(scaled.width, scaled.height, bg.color);
    compositeApi.blendOver(region, scaled, 1);
  }
  if (overlay !== null) compositeApi.blendOver(region, overlay, 1);
  return region;
}

export function previewImage(state: EditorState, resolve: CelResolver, opts: PreviewImageOptions | undefined): PreviewImage {
  const o: PreviewImageOptions = opts ?? {};
  if (typeof o !== 'object' || o === null) throw new Error('미리보기 옵션은 객체여야 합니다.');
  const frames = parseFrames(state, o.frame);
  const maxSize = parseMaxSize(o.maxSize);
  const bg = parseBackground(o.background);
  const grid = parseGrid(o.grid);
  const layer = o.layer ?? null;
  // 레이어 지정 오류를 크기 계산보다 먼저 알린다. 숨김·불투명도는 무시하고 그 셀 하나만 그린다
  const cels =
    layer === null
      ? null
      : frames.map((k) => {
          const r = resolve(state, { layer, frame: k });
          if (typeof r === 'string') throw new Error(celErrorText(state, r));
          return r.cel;
        });

  const W = state.doc.width;
  const H = state.doc.height;
  const n = frames.length;
  const gap = PREVIEW_IMAGE_GAP_PX;
  const scale = Math.max(1, Math.min(Math.floor((maxSize - (n - 1) * gap) / (n * W)), Math.floor(maxSize / H)));
  const frameW = W * scale;
  const width = n * frameW + (n - 1) * gap;
  const height = H * scale;
  // 배율 1에서도 넘으면 축소해야 하는데, 축소는 화소를 망가뜨리므로 하지 않는다
  if (width > PREVIEW_IMAGE_HARD_LIMIT || height > PREVIEW_IMAGE_HARD_LIMIT) {
    throw new Error(
      `미리보기 이미지가 배율 ${scale}에서 ${width}×${height}px로 상한 ${PREVIEW_IMAGE_HARD_LIMIT}px을 넘습니다. ` +
        `화소를 줄여 그리지 않으므로 frame에 프레임 번호를 넣어 프레임을 하나씩 보세요.`,
    );
  }

  const overlay = grid && scale >= 4 ? gridOverlay(frameW, height, scale) : null;
  const out = bufferApi.create(width, height);
  for (let k = 0; k < n; k++) {
    const left = k * (frameW + gap);
    const src = cels === null ? compositeApi.compositeFrame(state.doc, frames[k]) : cels[k];
    bufferApi.paste(out, renderFrame(src, scale, bg, overlay), left, 0, 'replace');
    if (k < n - 1) {
      const d = out.data;
      for (let y = 0; y < height; y++) {
        for (let x = left + frameW; x < left + frameW + gap; x++) setPixel(d, (y * width + x) * 4, GAP_COLOR);
      }
    }
  }
  return { png: base64Api.encode(pngApi.encode(out)), width, height, scale, frames };
}
