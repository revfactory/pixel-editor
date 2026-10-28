import {
  DEFAULT_DOC_NAME,
  DEFAULT_PALETTE,
  DOC_SIZE_MAX,
  DOC_SIZE_MIN,
  FRAME_DURATION_DEFAULT,
  FRAME_DURATION_MAX,
  FRAME_DURATION_MIN,
} from './types';
import type {
  Cel,
  DocumentApi,
  Frame,
  FrameId,
  Layer,
  LayerId,
  NewDocumentOptions,
  PixelDocument,
  RGBA,
} from './types';

// 같은 웨이브의 buffer.ts는 아직 만들어지는 중이라 쓰지 않고 버퍼를 직접 만든다.
function emptyCel(width: number, height: number): Cel {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function copyCel(cel: Cel): Cel {
  return { width: cel.width, height: cel.height, data: new Uint8ClampedArray(cel.data) };
}

// 팔레트 색은 객체째 복사한다. 상수 DEFAULT_PALETTE의 객체를 문서가 공유하면 수정이 상수로 번진다.
function copyColor(c: RGBA): RGBA {
  return { r: c.r, g: c.g, b: c.b, a: c.a };
}

function isDocSize(v: number): boolean {
  return Number.isInteger(v) && v >= DOC_SIZE_MIN && v <= DOC_SIZE_MAX;
}

function isDuration(v: number): boolean {
  return Number.isInteger(v) && v >= FRAME_DURATION_MIN && v <= FRAME_DURATION_MAX;
}

function isChannel(v: number): boolean {
  return Number.isInteger(v) && v >= 0 && v <= 255;
}

function create(opts: NewDocumentOptions): PixelDocument {
  if (!isDocSize(opts.width)) {
    throw new RangeError(`문서 너비는 ${DOC_SIZE_MIN}~${DOC_SIZE_MAX} 사이 정수여야 합니다(받은 값 ${opts.width}).`);
  }
  if (!isDocSize(opts.height)) {
    throw new RangeError(`문서 높이는 ${DOC_SIZE_MIN}~${DOC_SIZE_MAX} 사이 정수여야 합니다(받은 값 ${opts.height}).`);
  }
  const { width, height } = opts;
  // 빈 이름으로 파일을 저장하면 파일 이름이 비므로 기본 이름으로 바꾼다
  const trimmed = opts.name?.trim() ?? '';
  const frame: Frame = { id: 'f1', duration: FRAME_DURATION_DEFAULT };
  const layer: Layer = {
    id: 'l1',
    name: '레이어 1',
    visible: true,
    opacity: 1,
    cels: new Map([[frame.id, emptyCel(width, height)]]),
  };
  return {
    name: trimmed === '' ? DEFAULT_DOC_NAME : trimmed,
    width,
    height,
    palette: (opts.palette ?? DEFAULT_PALETTE).map(copyColor),
    layers: [layer],
    frames: [frame],
    tags: [],
  };
}

function findLayer(doc: PixelDocument, layerId: LayerId): Layer | undefined {
  return doc.layers.find((l) => l.id === layerId);
}

function layerIndex(doc: PixelDocument, layerId: LayerId): number {
  return doc.layers.findIndex((l) => l.id === layerId);
}

function frameIndex(doc: PixelDocument, frameId: FrameId): number {
  return doc.frames.findIndex((f) => f.id === frameId);
}

function getCel(doc: PixelDocument, layerId: LayerId, frameId: FrameId): Cel {
  const layer = findLayer(doc, layerId);
  if (layer === undefined) throw new Error(`레이어 '${layerId}'가 문서에 없습니다.`);
  // 삭제된 프레임의 셀이 Map에 남아 있어도 문서 프레임이 아니면 찾지 않은 것으로 본다
  if (frameIndex(doc, frameId) < 0) throw new Error(`프레임 '${frameId}'가 문서에 없습니다.`);
  const cel = layer.cels.get(frameId);
  if (cel === undefined) throw new Error(`레이어 '${layerId}'에 프레임 '${frameId}'의 셀이 없습니다.`);
  return cel;
}

function celAt(doc: PixelDocument, layerIdx: number, frameIdx: number): Cel {
  if (!Number.isInteger(layerIdx) || layerIdx < 0 || layerIdx >= doc.layers.length) {
    throw new Error(`레이어 인덱스 ${layerIdx}는 0~${doc.layers.length - 1} 범위를 벗어납니다.`);
  }
  if (!Number.isInteger(frameIdx) || frameIdx < 0 || frameIdx >= doc.frames.length) {
    throw new Error(`프레임 인덱스 ${frameIdx}는 0~${doc.frames.length - 1} 범위를 벗어납니다.`);
  }
  const layer = doc.layers[layerIdx];
  const frame = doc.frames[frameIdx];
  const cel = layer.cels.get(frame.id);
  if (cel === undefined) throw new Error(`레이어 '${layer.id}'에 프레임 '${frame.id}'의 셀이 없습니다.`);
  return cel;
}

function uniqueId(doc: PixelDocument, prefix: 'l' | 'f'): string {
  const used = new Set<string>(prefix === 'l' ? doc.layers.map((l) => l.id) : doc.frames.map((f) => f.id));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

function makeLayer(doc: PixelDocument, name: string): Layer {
  const cels = new Map<FrameId, Cel>();
  for (const f of doc.frames) cels.set(f.id, emptyCel(doc.width, doc.height));
  return { id: uniqueId(doc, 'l'), name, visible: true, opacity: 1, cels };
}

function clone(doc: PixelDocument): PixelDocument {
  return {
    name: doc.name,
    width: doc.width,
    height: doc.height,
    palette: doc.palette.map(copyColor),
    layers: doc.layers.map((l) => {
      const cels = new Map<FrameId, Cel>();
      for (const [fid, cel] of l.cels) cels.set(fid, copyCel(cel));
      return { id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, cels };
    }),
    frames: doc.frames.map((f) => ({ id: f.id, duration: f.duration })),
    tags: doc.tags.map((t) => ({ name: t.name, from: t.from, to: t.to, direction: t.direction })),
  };
}

function validate(doc: PixelDocument): string[] {
  const errors: string[] = [];
  const { width, height } = doc;

  if (!isDocSize(width)) errors.push(`문서 너비는 ${DOC_SIZE_MIN}~${DOC_SIZE_MAX} 사이 정수여야 합니다(현재 ${width}).`);
  if (!isDocSize(height)) errors.push(`문서 높이는 ${DOC_SIZE_MIN}~${DOC_SIZE_MAX} 사이 정수여야 합니다(현재 ${height}).`);
  if (doc.layers.length === 0) errors.push('레이어가 하나도 없습니다.');
  if (doc.frames.length === 0) errors.push('프레임이 하나도 없습니다.');

  const layerIds = new Set<string>();
  for (const l of doc.layers) {
    if (layerIds.has(l.id)) errors.push(`레이어 id '${l.id}'가 두 번 이상 쓰였습니다.`);
    layerIds.add(l.id);
    if (!(Number.isFinite(l.opacity) && l.opacity >= 0 && l.opacity <= 1)) {
      errors.push(`레이어 '${l.id}'의 불투명도는 0~1 사이여야 합니다(현재 ${l.opacity}).`);
    }
  }

  const frameIds = new Set<string>();
  doc.frames.forEach((f, i) => {
    if (frameIds.has(f.id)) errors.push(`프레임 id '${f.id}'가 두 번 이상 쓰였습니다.`);
    frameIds.add(f.id);
    if (!isDuration(f.duration)) {
      errors.push(
        `프레임 ${i}('${f.id}')의 시간은 ${FRAME_DURATION_MIN}~${FRAME_DURATION_MAX}ms 사이 정수여야 합니다(현재 ${f.duration}).`,
      );
    }
  });

  // 셀 버퍼를 두 셀이 함께 쓰면 한쪽을 칠할 때 다른 쪽도 바뀌므로 공유도 위반으로 본다
  const seenData = new Set<Uint8ClampedArray>();
  // 중복 프레임 id는 위에서 한 번만 알리고, 셀 검사는 고유 id마다 한 번씩 한다
  for (const l of doc.layers) {
    for (const fid of frameIds) {
      const cel = l.cels.get(fid);
      if (cel === undefined) {
        errors.push(`레이어 '${l.id}'에 프레임 '${fid}'의 셀이 없습니다.`);
        continue;
      }
      if (cel.width !== width || cel.height !== height) {
        errors.push(`레이어 '${l.id}' 프레임 '${fid}' 셀 크기 ${cel.width}×${cel.height}가 문서 크기 ${width}×${height}와 다릅니다.`);
      } else if (cel.data.length !== width * height * 4) {
        errors.push(`레이어 '${l.id}' 프레임 '${fid}' 셀 데이터 길이는 ${width * height * 4}여야 합니다(현재 ${cel.data.length}).`);
      }
      if (seenData.has(cel.data)) {
        errors.push(`레이어 '${l.id}' 프레임 '${fid}' 셀이 다른 셀과 같은 화소 버퍼를 함께 씁니다.`);
      }
      seenData.add(cel.data);
    }
    for (const fid of l.cels.keys()) {
      if (!frameIds.has(fid)) errors.push(`레이어 '${l.id}'에 문서에 없는 프레임 '${fid}'의 셀이 남아 있습니다.`);
    }
  }

  doc.palette.forEach((c, i) => {
    if (!(isChannel(c.r) && isChannel(c.g) && isChannel(c.b) && isChannel(c.a))) {
      errors.push(`팔레트 ${i}번 색의 RGBA 값은 0~255 사이 정수여야 합니다.`);
    }
  });

  for (const t of doc.tags) {
    const ok = Number.isInteger(t.from) && Number.isInteger(t.to) && t.from >= 0 && t.from <= t.to && t.to < doc.frames.length;
    if (!ok) errors.push(`태그 '${t.name}'의 프레임 구간 ${t.from}~${t.to}가 문서 프레임 범위를 벗어납니다.`);
  }

  return errors;
}

export const documentApi: DocumentApi = {
  create,
  findLayer,
  layerIndex,
  frameIndex,
  getCel,
  celAt,
  uniqueId,
  makeLayer,
  clone,
  validate,
};
