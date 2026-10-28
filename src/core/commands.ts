// 구조 변경 명령(레이어·프레임·팔레트·문서 이름). 만든 시점에 필요한 값을 붙잡아
// apply·revert를 번갈아 여러 번 불러도 같은 결과가 나오게 한다(실행 취소·다시 실행 반복).
// 화소 변경은 히스토리 트랜잭션이 맡고, 이 파일은 셀을 새로 만들거나 넣고 빼기만 한다.
import { bufferApi } from './buffer';
import { colorApi } from './color';
import { documentApi } from './document';
import { FRAME_DURATION_DEFAULT, FRAME_DURATION_MAX, FRAME_DURATION_MIN } from './types';
import type {
  Cel,
  CelRegion,
  Command,
  CommandsApi,
  DocChange,
  DocChangeKind,
  Frame,
  FrameId,
  Layer,
  LayerId,
  LayerPropsPatch,
  PixelDocument,
  RGBA,
} from './types';

const LAYER_CHANGE: DocChange = { kinds: ['layers'] };
// 셀이 생기거나 사라지는 레이어 명령은 렌더러가 화소도 다시 그려야 한다
const LAYER_CELS_CHANGE: DocChange = { kinds: ['layers', 'pixels'] };
// 명세대로 프레임 명령은 모두 'frames'와 'pixels'를 알린다. 프레임 순서·개수가 바뀌면 같은 인덱스가 다른 셀을 가리킨다
const FRAME_CHANGE: DocChange = { kinds: ['frames', 'pixels'] };
const PALETTE_CHANGE: DocChange = { kinds: ['palette'] };
const META_CHANGE: DocChange = { kinds: ['meta'] };

// ─────────────────────────────────────────────────────────────
// 보조 함수
// ─────────────────────────────────────────────────────────────

function requireLayer(doc: PixelDocument, layerId: LayerId): Layer {
  const layer = documentApi.findLayer(doc, layerId);
  if (layer === undefined) throw new Error(`레이어 '${layerId}'가 문서에 없습니다.`);
  return layer;
}

function requireLayerIndex(doc: PixelDocument, layerId: LayerId): number {
  const i = documentApi.layerIndex(doc, layerId);
  if (i < 0) throw new Error(`레이어 '${layerId}'가 문서에 없습니다.`);
  return i;
}

function requireFrameIndex(doc: PixelDocument, frameId: FrameId): number {
  const i = documentApi.frameIndex(doc, frameId);
  if (i < 0) throw new Error(`프레임 '${frameId}'가 문서에 없습니다.`);
  return i;
}

function assertFrameIndex(doc: PixelDocument, index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= doc.frames.length) {
    throw new RangeError(`프레임 인덱스 ${index}는 0~${doc.frames.length - 1} 범위를 벗어납니다.`);
  }
}

function assertInteger(value: number, what: string): void {
  if (!Number.isInteger(value)) throw new RangeError(`${what}는 정수여야 합니다(받은 값 ${value}).`);
}

/** 정수 인덱스를 0~max로 자른다. 끝 너머 위치를 주면 맨 끝으로 본다 */
function clampIndex(index: number, max: number): number {
  return Math.min(Math.max(index, 0), max);
}

/** ms를 반올림하고 허용 범위로 자른다. 숫자가 아니면 RangeError */
function normalizeDuration(ms: number): number {
  if (!Number.isFinite(ms)) throw new RangeError(`프레임 시간은 숫자여야 합니다(받은 값 ${ms}).`);
  return Math.min(Math.max(Math.round(ms), FRAME_DURATION_MIN), FRAME_DURATION_MAX);
}

function emptyCel(doc: PixelDocument): Cel {
  return bufferApi.create(doc.width, doc.height);
}

function copyColor(c: RGBA): RGBA {
  return { r: c.r, g: c.g, b: c.b, a: c.a };
}

function isChannel(v: number): boolean {
  return Number.isInteger(v) && v >= 0 && v <= 255;
}

/** '레이어 N' 중 레이어 이름으로 쓰이지 않은 가장 작은 N */
function defaultLayerName(doc: PixelDocument): string {
  const used = new Set(doc.layers.map((l) => l.name));
  let n = 1;
  while (used.has(`레이어 ${n}`)) n++;
  return `레이어 ${n}`;
}

/**
 * 프레임 하나의 셀을 레이어마다 넣고 빼는 도우미.
 * 뺄 때 실제 셀 객체를 보관했다가 넣을 때 그대로 돌려놓아, 트랜잭션이 남긴 화소 패치가 같은 셀을 다시 찾게 한다.
 * 같은 히스토리 안에서는 기록이 역순으로 되돌아가므로 넣을 때의 레이어 구성은 뺄 때와 같다.
 * 그래도 보관한 셀이 없는 레이어가 있으면 투명 셀을 만들어 "모든 레이어가 모든 프레임 셀을 가진다"는 불변 조건을 지킨다.
 */
function insertFrameCels(doc: PixelDocument, frameId: FrameId, cels: Map<LayerId, Cel>): void {
  for (const layer of doc.layers) {
    layer.cels.set(frameId, cels.get(layer.id) ?? emptyCel(doc));
  }
}

function takeFrameCels(doc: PixelDocument, frameId: FrameId, into: Map<LayerId, Cel>): void {
  into.clear();
  for (const layer of doc.layers) {
    const cel = layer.cels.get(frameId);
    if (cel !== undefined) into.set(layer.id, cel);
    layer.cels.delete(frameId);
  }
}

/** frames 배열의 index 위치에 프레임과 셀을 넣는 명령 공통부(addFrame·duplicateFrame) */
function insertFrameCommand(label: string, index: number, frame: Frame, cels: Map<LayerId, Cel>): Command {
  return {
    label,
    change: FRAME_CHANGE,
    apply(doc: PixelDocument): void {
      if (documentApi.frameIndex(doc, frame.id) >= 0) {
        throw new Error(`프레임 '${frame.id}'가 이미 문서에 있습니다.`);
      }
      doc.frames.splice(clampIndex(index, doc.frames.length), 0, frame);
      insertFrameCels(doc, frame.id, cels);
    },
    revert(doc: PixelDocument): void {
      const i = requireFrameIndex(doc, frame.id);
      doc.frames.splice(i, 1);
      takeFrameCels(doc, frame.id, cels);
    },
  };
}

// ─────────────────────────────────────────────────────────────
// 레이어 명령
// ─────────────────────────────────────────────────────────────

function addLayer(doc: PixelDocument, index: number, name?: string): Command {
  assertInteger(index, '레이어 위치');
  const trimmed = name?.trim() ?? '';
  // 레이어를 지금 만들어 id를 고정한다. 다시 실행해도 같은 id여야 뒤따르는 화소 패치가 같은 레이어를 찾는다
  const layer = documentApi.makeLayer(doc, trimmed === '' ? defaultLayerName(doc) : trimmed);
  const at = clampIndex(index, doc.layers.length);
  return {
    label: '레이어 추가',
    change: LAYER_CELS_CHANGE,
    apply(d: PixelDocument): void {
      if (documentApi.layerIndex(d, layer.id) >= 0) throw new Error(`레이어 '${layer.id}'가 이미 문서에 있습니다.`);
      d.layers.splice(clampIndex(at, d.layers.length), 0, layer);
    },
    revert(d: PixelDocument): void {
      d.layers.splice(requireLayerIndex(d, layer.id), 1);
    },
  };
}

function removeLayer(doc: PixelDocument, layerId: LayerId): Command | null {
  const index = requireLayerIndex(doc, layerId);
  if (doc.layers.length <= 1) return null;
  // 레이어 객체를 셀째 붙잡아 두고 되돌릴 때 같은 위치에 그대로 넣는다
  const layer = doc.layers[index];
  return {
    label: '레이어 삭제',
    change: LAYER_CELS_CHANGE,
    apply(d: PixelDocument): void {
      d.layers.splice(requireLayerIndex(d, layer.id), 1);
    },
    revert(d: PixelDocument): void {
      if (documentApi.layerIndex(d, layer.id) >= 0) throw new Error(`레이어 '${layer.id}'가 이미 문서에 있습니다.`);
      d.layers.splice(clampIndex(index, d.layers.length), 0, layer);
    },
  };
}

function moveLayer(doc: PixelDocument, layerId: LayerId, toIndex: number): Command | null {
  assertInteger(toIndex, '레이어 위치');
  const from = requireLayerIndex(doc, layerId);
  // toIndex는 옮긴 뒤 레이어가 놓일 인덱스다
  const to = clampIndex(toIndex, doc.layers.length - 1);
  if (from === to) return null;
  const place = (d: PixelDocument, at: number): void => {
    const [layer] = d.layers.splice(requireLayerIndex(d, layerId), 1);
    d.layers.splice(at, 0, layer);
  };
  return {
    label: '레이어 순서 변경',
    change: LAYER_CHANGE,
    apply(d: PixelDocument): void {
      place(d, to);
    },
    revert(d: PixelDocument): void {
      place(d, from);
    },
  };
}

interface LayerProps {
  name: string;
  visible: boolean;
  opacity: number;
}

function setLayerProps(doc: PixelDocument, layerId: LayerId, patch: LayerPropsPatch): Command | null {
  const layer = requireLayer(doc, layerId);
  const before: Partial<LayerProps> = {};
  const after: Partial<LayerProps> = {};

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (name !== '' && name !== layer.name) {
      before.name = layer.name;
      after.name = name;
    }
  }
  if (patch.visible !== undefined && patch.visible !== layer.visible) {
    before.visible = layer.visible;
    after.visible = patch.visible;
  }
  // NaN은 자를 수 없으므로 무시한다
  if (patch.opacity !== undefined && !Number.isNaN(patch.opacity)) {
    const opacity = Math.min(Math.max(patch.opacity, 0), 1);
    if (opacity !== layer.opacity) {
      before.opacity = layer.opacity;
      after.opacity = opacity;
    }
  }
  if (before.name === undefined && before.visible === undefined && before.opacity === undefined) return null;

  const write = (d: PixelDocument, values: Partial<LayerProps>): void => {
    const target = requireLayer(d, layerId);
    if (values.name !== undefined) target.name = values.name;
    if (values.visible !== undefined) target.visible = values.visible;
    if (values.opacity !== undefined) target.opacity = values.opacity;
  };
  return {
    label: '레이어 속성 변경',
    change: LAYER_CHANGE,
    apply(d: PixelDocument): void {
      write(d, after);
    },
    revert(d: PixelDocument): void {
      write(d, before);
    },
  };
}

// ─────────────────────────────────────────────────────────────
// 프레임 명령
// ─────────────────────────────────────────────────────────────

function addFrame(doc: PixelDocument, index: number, duration?: number): Command {
  assertInteger(index, '프레임 위치');
  const frame: Frame = {
    id: documentApi.uniqueId(doc, 'f'),
    duration: normalizeDuration(duration ?? FRAME_DURATION_DEFAULT),
  };
  const cels = new Map<LayerId, Cel>();
  for (const layer of doc.layers) cels.set(layer.id, emptyCel(doc));
  return insertFrameCommand('프레임 추가', clampIndex(index, doc.frames.length), frame, cels);
}

function duplicateFrame(doc: PixelDocument, frameIndex: number): Command {
  assertFrameIndex(doc, frameIndex);
  const source = doc.frames[frameIndex];
  const frame: Frame = { id: documentApi.uniqueId(doc, 'f'), duration: source.duration };
  // 지금 셀 사본을 떠 둔다. 원본 셀을 함께 쓰면 사본을 칠할 때 원본도 바뀐다
  const cels = new Map<LayerId, Cel>();
  for (const layer of doc.layers) {
    cels.set(layer.id, bufferApi.clone(documentApi.getCel(doc, layer.id, source.id)));
  }
  return insertFrameCommand('프레임 복제', frameIndex + 1, frame, cels);
}

function removeFrame(doc: PixelDocument, frameIndex: number): Command | null {
  assertFrameIndex(doc, frameIndex);
  if (doc.frames.length <= 1) return null;
  const frame = doc.frames[frameIndex];
  const cels = new Map<LayerId, Cel>();
  return {
    label: '프레임 삭제',
    change: FRAME_CHANGE,
    apply(d: PixelDocument): void {
      d.frames.splice(requireFrameIndex(d, frame.id), 1);
      // 실제 셀 객체를 보관해 되돌릴 때 같은 id·같은 셀로 넣는다
      takeFrameCels(d, frame.id, cels);
    },
    revert(d: PixelDocument): void {
      if (documentApi.frameIndex(d, frame.id) >= 0) throw new Error(`프레임 '${frame.id}'가 이미 문서에 있습니다.`);
      d.frames.splice(clampIndex(frameIndex, d.frames.length), 0, frame);
      insertFrameCels(d, frame.id, cels);
    },
  };
}

function moveFrame(doc: PixelDocument, from: number, to: number): Command | null {
  assertFrameIndex(doc, from);
  assertInteger(to, '프레임 위치');
  // to는 옮긴 뒤 프레임이 놓일 인덱스다
  const target = clampIndex(to, doc.frames.length - 1);
  if (from === target) return null;
  const frameId = doc.frames[from].id;
  const place = (d: PixelDocument, at: number): void => {
    const [frame] = d.frames.splice(requireFrameIndex(d, frameId), 1);
    d.frames.splice(at, 0, frame);
  };
  return {
    label: '프레임 순서 변경',
    change: FRAME_CHANGE,
    apply(d: PixelDocument): void {
      place(d, target);
    },
    revert(d: PixelDocument): void {
      place(d, from);
    },
  };
}

function setFrameDuration(doc: PixelDocument, frameIndex: number, ms: number): Command | null {
  assertFrameIndex(doc, frameIndex);
  const frame = doc.frames[frameIndex];
  const after = normalizeDuration(ms);
  const before = frame.duration;
  if (after === before) return null;
  const write = (d: PixelDocument, value: number): void => {
    d.frames[requireFrameIndex(d, frame.id)].duration = value;
  };
  return {
    label: '프레임 시간 변경',
    change: FRAME_CHANGE,
    apply(d: PixelDocument): void {
      write(d, after);
    },
    revert(d: PixelDocument): void {
      write(d, before);
    },
  };
}

// ─────────────────────────────────────────────────────────────
// 팔레트·이름·묶음
// ─────────────────────────────────────────────────────────────

function samePalette(a: readonly RGBA[], b: readonly RGBA[]): boolean {
  return a.length === b.length && a.every((c, i) => colorApi.equals(c, b[i]));
}

function setPalette(doc: PixelDocument, colors: readonly RGBA[]): Command | null {
  colors.forEach((c, i) => {
    if (!(isChannel(c.r) && isChannel(c.g) && isChannel(c.b) && isChannel(c.a))) {
      throw new RangeError(`팔레트 ${i}번 색의 RGBA 값은 0~255 사이 정수여야 합니다.`);
    }
  });
  if (samePalette(doc.palette, colors)) return null;
  // 호출자가 넘긴 배열·색 객체를 나중에 고쳐도 기록이 바뀌지 않도록 사본을 붙잡는다
  const before = doc.palette.map(copyColor);
  const after = colors.map(copyColor);
  return {
    label: '팔레트 변경',
    change: PALETTE_CHANGE,
    apply(d: PixelDocument): void {
      d.palette = after.map(copyColor);
    },
    revert(d: PixelDocument): void {
      d.palette = before.map(copyColor);
    },
  };
}

function rename(doc: PixelDocument, name: string): Command | null {
  const after = name.trim();
  const before = doc.name;
  // 빈 이름은 저장 파일 이름이 비게 되므로 받지 않는다
  if (after === '' || after === before) return null;
  return {
    label: '문서 이름 변경',
    change: META_CHANGE,
    apply(d: PixelDocument): void {
      d.name = after;
    },
    revert(d: PixelDocument): void {
      d.name = before;
    },
  };
}

/** 하위 명령 change를 합친다. 'pixels'를 알리면서 영역을 생략한 하위 명령이 하나라도 있으면 영역도 생략한다(전체 다시 그리기) */
function mergeChanges(cmds: readonly Command[]): DocChange {
  const kinds: DocChangeKind[] = [];
  const regions: CelRegion[] = [];
  let regionsKnown = true;
  for (const cmd of cmds) {
    for (const k of cmd.change.kinds) {
      if (!kinds.includes(k)) kinds.push(k);
    }
    if (!cmd.change.kinds.includes('pixels')) continue;
    if (cmd.change.regions === undefined) regionsKnown = false;
    else regions.push(...cmd.change.regions);
  }
  if (kinds.includes('pixels') && regionsKnown) return { kinds, regions };
  return { kinds };
}

function group(label: string, cmds: readonly Command[]): Command {
  const list = cmds.slice();
  return {
    label,
    change: mergeChanges(list),
    apply(doc: PixelDocument): void {
      let done = 0;
      try {
        for (; done < list.length; done++) list[done].apply(doc);
      } catch (err) {
        // 중간에 실패하면 이미 적용한 하위 명령을 역순으로 되돌려 문서가 반쯤 바뀐 채로 남지 않게 한다
        for (let i = done - 1; i >= 0; i--) list[i].revert(doc);
        throw err;
      }
    },
    revert(doc: PixelDocument): void {
      let i = list.length - 1;
      try {
        for (; i >= 0; i--) list[i].revert(doc);
      } catch (err) {
        for (let j = i + 1; j < list.length; j++) list[j].apply(doc);
        throw err;
      }
    },
  };
}

export const commandsApi: CommandsApi = {
  addLayer,
  removeLayer,
  moveLayer,
  setLayerProps,
  addFrame,
  duplicateFrame,
  removeFrame,
  moveFrame,
  setFrameDuration,
  setPalette,
  rename,
  group,
};
