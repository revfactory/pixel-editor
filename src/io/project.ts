// 프로젝트 파일(.pxe.json) 저장·불러오기(io-project-palette). DOM을 쓰지 않는다.
// 셀은 에디터의 RGBA 버퍼를 그대로 PNG로 인코딩해 base64로 적는다. 캔버스를 거치지 않아 반투명 화소의 RGB가 보존된다.
import { bufferApi } from '../core/buffer';
import { colorApi } from '../core/color';
import { documentApi } from '../core/document';
import { DEFAULT_DOC_NAME, DOC_SIZE_MAX, DOC_SIZE_MIN, FRAME_DURATION_MAX, FRAME_DURATION_MIN } from '../core/types';
import type { Cel, Frame, FrameId, Layer, PixelDocument, RGBA, Tag, TagDirection } from '../core/types';
import { base64Api } from './base64';
import { fileNameApi } from './filename';
import { pngApi } from './png';
import { PROJECT_EXTENSION, PROJECT_FORMAT_ID, PROJECT_VERSION } from './types';
import type { ProjectApi, ProjectFileV1, ProjectParseResult } from './types';

// ─────────────────────────────────────────────────────────────
// 저장
// ─────────────────────────────────────────────────────────────

function serialize(doc: PixelDocument): string {
  const cels: { layer: string; frame: number; png: string }[] = [];
  for (const layer of doc.layers) {
    doc.frames.forEach((frame, frameIndex) => {
      const cel = layer.cels.get(frame.id);
      // 빈 셀은 불러올 때 투명 버퍼로 다시 만들어지므로 적지 않는다(파일 크기를 줄인다)
      if (cel === undefined || bufferApi.isEmpty(cel)) return;
      cels.push({ layer: layer.id, frame: frameIndex, png: base64Api.encode(pngApi.encode(cel)) });
    });
  }
  const file: ProjectFileV1 = {
    format: PROJECT_FORMAT_ID,
    version: PROJECT_VERSION,
    name: doc.name,
    width: doc.width,
    height: doc.height,
    palette: doc.palette.map((c) => colorApi.toHex(c)),
    layers: doc.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity })),
    frames: doc.frames.map((f) => ({ id: f.id, duration: f.duration })),
    tags: doc.tags.map((t) => ({ name: t.name, from: t.from, to: t.to, direction: t.direction })),
    cels,
  };
  return JSON.stringify(file);
}

/** 파일 이름에만 줄기 규칙을 쓴다. 파일 안의 name 필드는 화면에 보이는 원래 이름 그대로 둔다 */
function filename(doc: PixelDocument): string {
  return `${fileNameApi.stem(doc.name)}${PROJECT_EXTENSION}`;
}

// ─────────────────────────────────────────────────────────────
// 불러오기
// 필드 검사는 처음 발견한 문제 하나를 오류로 돌려준다. 내부에서는 예외로 빠져나오고 parse가 결과 객체로 바꾼다.
// ─────────────────────────────────────────────────────────────

class ProjectFileError extends Error {}

function fail(message: string): never {
  throw new ProjectFileError(message);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 오류 문구에 넣을 값. 긴 값(셀 base64 등)은 잘라서 문구가 화면을 덮지 않게 한다 */
function show(v: unknown): string {
  const text = v === undefined ? 'undefined' : JSON.stringify(v);
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readArray(v: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(v)) fail(`${field} 항목은 배열이어야 합니다(받은 값 ${show(v)}).`);
  return v;
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function readVersion(v: unknown): void {
  if (!isInt(v) || v < 1) fail(`version 값이 올바르지 않습니다(받은 값 ${show(v)}).`);
  if (v > PROJECT_VERSION) {
    fail(`파일 버전(${v})이 이 에디터가 읽을 수 있는 버전(${PROJECT_VERSION})보다 높습니다. 에디터를 새 버전으로 바꾼 뒤 여세요.`);
  }
}

function readSize(v: unknown, field: 'width' | 'height'): number {
  if (!isInt(v) || v < DOC_SIZE_MIN || v > DOC_SIZE_MAX) {
    fail(`${field} 값은 ${DOC_SIZE_MIN}~${DOC_SIZE_MAX} 사이 정수여야 합니다(받은 값 ${show(v)}).`);
  }
  return v;
}

function readName(v: unknown): string {
  if (typeof v !== 'string') fail(`name 값은 문자열이어야 합니다(받은 값 ${show(v)}).`);
  // 빈 이름이면 저장 파일 이름이 '.pxe.json'이 되므로 새 문서와 같은 기본 이름을 쓴다
  return v.trim() === '' ? DEFAULT_DOC_NAME : v;
}

function readPalette(v: unknown): RGBA[] {
  return readArray(v, 'palette').map((item, i) => {
    const c = typeof item === 'string' ? colorApi.parseHex(item) : null;
    if (c === null) fail(`팔레트 ${i}번 색(${show(item)})을 색 문자열로 읽을 수 없습니다.`);
    return c;
  });
}

interface LayerEntry {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly opacity: number;
}

function readLayers(v: unknown): LayerEntry[] {
  const list = readArray(v, 'layers');
  if (list.length === 0) fail('레이어가 하나도 없습니다.');
  const ids = new Set<string>();
  return list.map((item, i) => {
    if (!isRecord(item)) fail(`레이어 ${i}번이 객체가 아닙니다.`);
    const { id, name, visible, opacity } = item;
    if (typeof id !== 'string' || id === '') fail(`레이어 ${i}번의 id는 비어 있지 않은 문자열이어야 합니다(받은 값 ${show(id)}).`);
    // id가 겹치면 셀이 어느 레이어 것인지 정할 수 없다
    if (ids.has(id)) fail(`레이어 id('${id}')가 두 번 이상 쓰였습니다.`);
    ids.add(id);
    if (typeof name !== 'string') fail(`레이어 '${id}'의 name 값은 문자열이어야 합니다(받은 값 ${show(name)}).`);
    if (typeof visible !== 'boolean') fail(`레이어 '${id}'의 visible 값은 true나 false여야 합니다(받은 값 ${show(visible)}).`);
    if (typeof opacity !== 'number' || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
      fail(`레이어 '${id}'의 opacity 값은 0~1 사이 숫자여야 합니다(받은 값 ${show(opacity)}).`);
    }
    return { id, name, visible, opacity };
  });
}

function readFrames(v: unknown): Frame[] {
  const list = readArray(v, 'frames');
  if (list.length === 0) fail('프레임이 하나도 없습니다.');
  const ids = new Set<string>();
  return list.map((item, i) => {
    if (!isRecord(item)) fail(`프레임 ${i}번이 객체가 아닙니다.`);
    const { id, duration } = item;
    if (typeof id !== 'string' || id === '') fail(`프레임 ${i}번의 id는 비어 있지 않은 문자열이어야 합니다(받은 값 ${show(id)}).`);
    if (ids.has(id)) fail(`프레임 id('${id}')가 두 번 이상 쓰였습니다.`);
    ids.add(id);
    if (!isInt(duration) || duration < FRAME_DURATION_MIN || duration > FRAME_DURATION_MAX) {
      fail(
        `프레임 ${i}번의 duration 값은 ${FRAME_DURATION_MIN}~${FRAME_DURATION_MAX} 사이 정수(ms)여야 합니다(받은 값 ${show(duration)}).`,
      );
    }
    return { id, duration };
  });
}

const TAG_DIRECTIONS: readonly TagDirection[] = ['forward', 'reverse', 'pingpong'];

function isTagDirection(v: unknown): v is TagDirection {
  return TAG_DIRECTIONS.some((d) => d === v);
}

function readTags(v: unknown, frameCount: number): Tag[] {
  return readArray(v, 'tags').map((item, i) => {
    if (!isRecord(item)) fail(`태그 ${i}번이 객체가 아닙니다.`);
    const { name, from, to, direction } = item;
    if (typeof name !== 'string') fail(`태그 ${i}번의 name 값은 문자열이어야 합니다(받은 값 ${show(name)}).`);
    if (!isInt(from) || !isInt(to) || from < 0 || from > to || to >= frameCount) {
      fail(`태그 ${i}번의 프레임 구간(${show(from)}~${show(to)})이 프레임 0~${frameCount - 1} 범위를 벗어납니다.`);
    }
    if (!isTagDirection(direction)) {
      fail(`태그 ${i}번의 direction 값은 ${TAG_DIRECTIONS.join(', ')} 중 하나여야 합니다(받은 값 ${show(direction)}).`);
    }
    return { name, from, to, direction };
  });
}

const PNG_SIGNATURE: readonly number[] = [137, 80, 78, 71, 13, 10, 26, 10];
/** 'IHDR'의 ASCII 바이트 */
const IHDR_NAME: readonly number[] = [73, 72, 68, 82];
/** IHDR 본문 길이(PNG 명세 11.2.2) */
const IHDR_LENGTH = 13;
/** 서명 8 + 길이 4 + 이름 4 + IHDR 본문 13 + CRC 4 */
const IHDR_END = 33;

/**
 * IHDR의 너비·높이만 미리 읽는다. 크기가 다른 셀을 화소까지 풀기 전에 거절해,
 * 조작된 파일의 아주 큰 PNG를 디코딩하느라 탭이 멈추지 않게 한다.
 * 첫 청크가 IHDR이 아니면 16~23바이트는 크기가 아니므로 읽지 않고 null을 돌려준다.
 * 그러면 pngApi.decode가 실제 원인(예: 첫 청크가 IHDR이 아님)을 오류 문구로 낸다
 */
function pngSize(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (bytes.length < IHDR_END) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  const u32 = (at: number): number => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
  if (u32(8) !== IHDR_LENGTH) return null;
  for (let i = 0; i < IHDR_NAME.length; i++) {
    if (bytes[12 + i] !== IHDR_NAME[i]) return null;
  }
  return { width: u32(16), height: u32(20) };
}

function decodeBase64(text: string, where: string): Uint8Array {
  try {
    return base64Api.decode(text);
  } catch (err) {
    return fail(`${where}의 png 값을 base64로 읽을 수 없습니다(${errorText(err)}).`);
  }
}

function decodePng(bytes: Uint8Array, where: string): Cel {
  try {
    return pngApi.decode(bytes);
  } catch (err) {
    return fail(`${where}의 PNG를 읽을 수 없습니다(${errorText(err)}).`);
  }
}

function checkCelSize(size: { readonly width: number; readonly height: number }, width: number, height: number, where: string): void {
  if (size.width !== width || size.height !== height) {
    fail(`${where}의 PNG 크기(${size.width}×${size.height})가 문서 크기(${width}×${height})와 다릅니다.`);
  }
}

/** 레이어 id → (프레임 인덱스 → 셀) */
function readCels(
  v: unknown,
  layerIds: ReadonlySet<string>,
  frameCount: number,
  width: number,
  height: number,
): Map<string, Map<number, Cel>> {
  const out = new Map<string, Map<number, Cel>>();
  readArray(v, 'cels').forEach((item, i) => {
    if (!isRecord(item)) fail(`셀 ${i}번이 객체가 아닙니다.`);
    const { layer, frame, png } = item;
    if (typeof layer !== 'string' || !layerIds.has(layer)) {
      fail(`셀 ${i}번의 layer 값(${show(layer)})은 layers에 있는 레이어 id여야 합니다.`);
    }
    if (!isInt(frame) || frame < 0 || frame >= frameCount) {
      fail(`셀 ${i}번의 frame 값(${show(frame)})은 0~${frameCount - 1} 사이 프레임 인덱스여야 합니다.`);
    }
    const where = `셀(레이어 '${layer}', 프레임 ${frame})`;
    if (typeof png !== 'string') fail(`${where}의 png 값은 문자열이어야 합니다.`);
    const byFrame = out.get(layer) ?? new Map<number, Cel>();
    // 같은 셀이 두 번 있으면 어느 쪽이 맞는지 알 수 없으므로 덮어쓰지 않고 거절한다
    if (byFrame.has(frame)) fail(`${where}이 두 번 이상 들어 있습니다.`);
    const bytes = decodeBase64(png, where);
    const header = pngSize(bytes);
    if (header !== null) checkCelSize(header, width, height, where);
    const cel = decodePng(bytes, where);
    checkCelSize(cel, width, height, where);
    byFrame.set(frame, cel);
    out.set(layer, byFrame);
  });
  return out;
}

function readDocument(raw: unknown): PixelDocument {
  if (!isRecord(raw)) fail('최상위 값이 객체가 아닙니다.');
  // 형식과 버전을 먼저 본다. 다른 형식·새 버전 파일은 필드 구조가 달라 필드 오류가 원인을 가리기 때문이다
  if (raw.format !== PROJECT_FORMAT_ID) {
    fail(`픽셀 에디터 프로젝트 파일이 아닙니다(format 값 ${show(raw.format)}, 기대 값 "${PROJECT_FORMAT_ID}").`);
  }
  readVersion(raw.version);
  const width = readSize(raw.width, 'width');
  const height = readSize(raw.height, 'height');
  const name = readName(raw.name);
  const palette = readPalette(raw.palette);
  const layerEntries = readLayers(raw.layers);
  const frames = readFrames(raw.frames);
  const tags = readTags(raw.tags, frames.length);
  const decoded = readCels(raw.cels, new Set(layerEntries.map((l) => l.id)), frames.length, width, height);

  const layers: Layer[] = layerEntries.map((entry) => {
    const byFrame = decoded.get(entry.id);
    const cels = new Map<FrameId, Cel>();
    // 파일에 없는 셀은 빈 셀이므로 투명 버퍼로 채워 "모든 레이어가 모든 프레임 셀을 가진다"를 지킨다
    frames.forEach((f, fi) => cels.set(f.id, byFrame?.get(fi) ?? bufferApi.create(width, height)));
    return { id: entry.id, name: entry.name, visible: entry.visible, opacity: entry.opacity, cels };
  });
  const doc: PixelDocument = { name, width, height, palette, layers, frames, tags };

  const problems = documentApi.validate(doc);
  if (problems.length > 0) fail(`문서 검사를 통과하지 못했습니다. ${problems.join(' ')}`);
  return doc;
}

function parse(text: string): ProjectParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `프로젝트 파일을 열 수 없습니다: JSON 형식이 아닙니다(${errorText(err)}).` };
  }
  try {
    return { ok: true, doc: readDocument(raw) };
  } catch (err) {
    // 필드 검사 오류가 아닌 예외(메모리 부족 등)도 호출한 쪽이 문서를 바꾸지 않도록 결과 객체로 돌려준다
    const reason = err instanceof ProjectFileError ? err.message : `예상하지 못한 오류가 났습니다(${errorText(err)}).`;
    return { ok: false, error: `프로젝트 파일을 열 수 없습니다: ${reason}` };
  }
}

export const projectApi: ProjectApi = { serialize, parse, filename };
