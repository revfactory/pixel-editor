// PNG·스프라이트 시트·JSON 내보내기(io-export). DOM·캔버스를 쓰지 않는다.
// 프레임 이미지는 셀 버퍼를 합성한 결과에서 바로 만든다. 캔버스를 거치면 알파 premultiply로
// 반투명 화소의 RGB가 바뀌기 때문이다(pixel-art-domain 1절).
import { bufferApi } from '../core/buffer';
import { compositeApi } from '../core/composite';
import type { PixelBuffer, PixelDocument } from '../core/types';
import { fileNameApi } from './filename';
import { pngApi } from './png';
import type {
  AsepriteSheetJson,
  ExportApi,
  ExportedFile,
  PngExportOptions,
  SheetFrameJson,
  SheetLayerJson,
  SheetTagJson,
  SpriteSheet,
  SpriteSheetLayoutResult,
  SpriteSheetOptions,
} from './types';

const PNG_MIME = 'image/png';
const JSON_MIME = 'application/json';

function assertScale(scale: number): void {
  // 소수 배율은 화소 크기를 고르지 않게 만들어 엔진의 PPU 설정과 맞지 않는다
  if (!Number.isInteger(scale) || scale < 1) {
    throw new RangeError(`내보내기 배율은 1 이상의 정수여야 합니다(받은 값 ${scale}).`);
  }
}

function assertPadding(padding: number): void {
  if (!Number.isInteger(padding) || padding < 0) {
    throw new RangeError(`프레임 간격은 0 이상의 정수여야 합니다(받은 값 ${padding}).`);
  }
}

function assertPositiveInt(value: number, what: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${what}는 1 이상의 정수여야 합니다(받은 값 ${value}).`);
  }
}

/**
 * 파일 이름 줄기. PNG·시트 PNG·시트 JSON 이름, meta.image, frames[].filename이 모두 이 값을 써야
 * 브라우저가 저장한 PNG 이름과 meta.image가 같아진다
 */
function baseName(doc: PixelDocument): string {
  return fileNameApi.stem(doc.name);
}

/** 배율 1이면 '', 아니면 '@2x' 같은 접미사 */
function scaleSuffix(scale: number): string {
  return scale === 1 ? '' : `@${scale}x`;
}

/** 보이는 레이어만 합성한 프레임을 최근접 확대한다. 어니언 스킨·격자·선택 표시는 렌더러 쪽에만 있어 들어가지 않는다 */
function frameImage(doc: PixelDocument, frameIndex: number, scale: number): PixelBuffer {
  const composed = compositeApi.compositeFrame(doc, frameIndex);
  // compositeFrame이 새 버퍼를 돌려주므로 배율 1이면 복사하지 않고 그대로 쓴다
  return scale === 1 ? composed : bufferApi.scaleNearest(composed, scale);
}

function png(doc: PixelDocument, opts: PngExportOptions): ExportedFile {
  assertScale(opts.scale);
  const image = frameImage(doc, opts.frameIndex, opts.scale);
  return {
    filename: `${baseName(doc)}${scaleSuffix(opts.scale)}.png`,
    mime: PNG_MIME,
    bytes: pngApi.encode(image),
  };
}

/** grid 열 수를 1~frameCount로 자른다. 소수는 내림, NaN은 1열로 본다 */
function columnCount(frameCount: number, opts: SpriteSheetOptions): number {
  const layout = opts.layout;
  if (layout.kind === 'horizontal') return frameCount;
  const requested = Math.floor(layout.columns);
  if (Number.isNaN(requested)) return 1;
  return Math.min(Math.max(requested, 1), frameCount);
}

function sheetLayout(
  frameCount: number,
  frameW: number,
  frameH: number,
  opts: SpriteSheetOptions,
): SpriteSheetLayoutResult {
  assertScale(opts.scale);
  assertPadding(opts.padding);
  // 프레임이 0개거나 크기가 0이면 PNG 크기가 0 이하가 되어 인코딩할 수 없다
  assertPositiveInt(frameCount, '프레임 수');
  assertPositiveInt(frameW, '프레임 너비');
  assertPositiveInt(frameH, '프레임 높이');

  const cellW = frameW * opts.scale;
  const cellH = frameH * opts.scale;
  const columns = columnCount(frameCount, opts);
  const rows = Math.ceil(frameCount / columns);
  const positions: { x: number; y: number }[] = [];
  for (let i = 0; i < frameCount; i++) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    // 간격은 프레임 사이에만 들어가고 가장자리에는 넣지 않는다
    positions.push({ x: col * (cellW + opts.padding), y: row * (cellH + opts.padding) });
  }
  return {
    positions,
    width: columns * cellW + (columns - 1) * opts.padding,
    height: rows * cellH + (rows - 1) * opts.padding,
  };
}

function sheet(doc: PixelDocument, opts: SpriteSheetOptions): SpriteSheet {
  const layout = sheetLayout(doc.frames.length, doc.width, doc.height, opts);
  const { scale } = opts;
  const name = baseName(doc);
  const stem = `${name}-sheet${scaleSuffix(scale)}`;
  const pngName = `${stem}.png`;
  const cellW = doc.width * scale;
  const cellH = doc.height * scale;

  // 간격과 남는 칸은 새 버퍼의 기본값(투명)으로 남는다
  const image = bufferApi.create(layout.width, layout.height);
  const frames: SheetFrameJson[] = [];
  doc.frames.forEach((frame, i) => {
    const pos = layout.positions[i];
    bufferApi.paste(image, frameImage(doc, i, scale), pos.x, pos.y, 'replace');
    frames.push({
      filename: `${name} ${i}.png`,
      frame: { x: pos.x, y: pos.y, w: cellW, h: cellH },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: cellW, h: cellH },
      sourceSize: { w: cellW, h: cellH },
      duration: frame.duration,
    });
  });

  const frameTags: SheetTagJson[] = doc.tags.map((t) => ({
    name: t.name,
    from: t.from,
    to: t.to,
    direction: t.direction,
  }));
  // 숨긴 레이어도 적는다. Aseprite도 모든 레이어를 meta.layers에 넣고, 엔진은 이 목록을 이름 참조에만 쓴다
  const layers: SheetLayerJson[] = doc.layers.map((l) => ({
    name: l.name,
    opacity: Math.min(255, Math.max(0, Math.round(l.opacity * 255))),
    blendMode: 'normal',
  }));

  const data: AsepriteSheetJson = {
    frames,
    meta: {
      app: 'pixel-editor',
      version: '1',
      image: pngName,
      format: 'RGBA8888',
      size: { w: layout.width, h: layout.height },
      scale: String(scale),
      frameTags,
      layers,
    },
  };

  return {
    png: { filename: pngName, mime: PNG_MIME, bytes: pngApi.encode(image) },
    json: {
      filename: `${stem}.json`,
      mime: JSON_MIME,
      // 레이어 이름에 한글이 들어가므로 UTF-8로 바꾼다
      bytes: new TextEncoder().encode(JSON.stringify(data, null, 2)),
    },
    data,
  };
}

export const exportApi: ExportApi = { png, sheet, sheetLayout };
