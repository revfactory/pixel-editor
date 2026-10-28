// CoreAction 처리기. UI 버튼·단축키·도구·디버그 훅이 보낸 액션을 받아
// 문서 변경은 commandsApi 명령(history.execute)이나 트랜잭션으로, 나머지 상태는 store.set으로 바꾼다.
// 예외는 밖으로 던지지 않고 ok=false와 message로 돌려준다. DOM을 쓰지 않는다.
import { bufferApi } from '../../../src/core/buffer';
import { colorApi } from '../../../src/core/color';
import { commandsApi } from '../../../src/core/commands';
import { documentApi } from '../../../src/core/document';
import { effectsApi } from '../../../src/core/effects';
import { BRUSH_SIZES, PREVIEW_SCALES, TOOL_IDS, ZOOM_LEVELS } from '../../../src/core/types';
import type {
  ActionResult,
  ActionsApi,
  ColorReplaceSettings,
  Command,
  CoreAction,
  EditorStore,
  EffectScope,
  EffectSettings,
  FillMode,
  LayerId,
  NoticeLevel,
  OnionSkinSettings,
  OutlinePlacement,
  OutlineSettings,
  Neighborhood,
  PixelDocument,
  Point,
  PreviewBackground,
  PreviewSettings,
  RGBA,
  Rect,
  ToolId,
  ToolOptions,
  ViewState,
} from '../../../src/core/types';

type ActionType = CoreAction['type'];
type ActionOf<T extends ActionType> = Extract<CoreAction, { readonly type: T }>;

// ─────────────────────────────────────────────────────────────
// 결과
// ─────────────────────────────────────────────────────────────

const OK: ActionResult = { ok: true };
const NO_CHANGE = '바뀐 것이 없습니다';
const NO_PIXEL_CHANGE = '바뀐 화소가 없습니다';
const ALREADY_IN_PALETTE = '이미 팔레트에 있는 색입니다';
const SAME_POSITION = '이미 그 위치입니다';

/** 요청한 상태가 되었다. 할 일이 없었으면 그 이유를 message로 붙인다 */
function done(message?: string): ActionResult {
  return message === undefined ? OK : { ok: true, message };
}

function fail(message: string): ActionResult {
  return { ok: false, message };
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

// ─────────────────────────────────────────────────────────────
// 값 검사·정리
// ─────────────────────────────────────────────────────────────

const NOTICE_LEVELS: readonly NoticeLevel[] = ['info', 'warn', 'error'];
const EFFECT_SCOPES: readonly EffectScope[] = ['cel', 'layer', 'frame', 'all'];
const FILL_MODES: readonly FillMode[] = ['contiguous', 'global'];
const PLACEMENTS: readonly OutlinePlacement[] = ['outside', 'inside'];
const NEIGHBORHOODS: readonly Neighborhood[] = [4, 8];
const MAX_ONION_FRAMES = 3;

function isChannel(v: number): boolean {
  return Number.isInteger(v) && v >= 0 && v <= 255;
}

/** 디버그 훅처럼 타입 검사를 거치지 않은 값도 들어오므로 실행 중에 다시 확인한다 */
function isColor(c: RGBA): boolean {
  return typeof c === 'object' && c !== null && isChannel(c.r) && isChannel(c.g) && isChannel(c.b) && isChannel(c.a);
}

/** 호출자가 넘긴 색 객체를 나중에 고쳐도 상태가 바뀌지 않게 사본을 둔다 */
function copyColor(c: RGBA): RGBA {
  return { r: c.r, g: c.g, b: c.b, a: c.a };
}

function isIndex(i: number, length: number): boolean {
  return Number.isInteger(i) && i >= 0 && i < length;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

/** 반올림한 정수. -0은 0으로 바꾼다(상태 비교·직렬화에서 -0이 따로 보이지 않게) */
function roundInt(v: number): number {
  const r = Math.round(v);
  return r === 0 ? 0 : r;
}

function floorInt(v: number): number {
  const r = Math.floor(v);
  return r === 0 ? 0 : r;
}

function isIntRect(r: Rect): boolean {
  return (
    typeof r === 'object' &&
    r !== null &&
    Number.isInteger(r.x) &&
    Number.isInteger(r.y) &&
    Number.isInteger(r.w) &&
    Number.isInteger(r.h)
  );
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

function samePoint(a: Point | null, b: Point | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y;
}

function sameToolOptions(a: ToolOptions, b: ToolOptions): boolean {
  return (
    a.brushSize === b.brushSize &&
    a.pixelPerfect === b.pixelPerfect &&
    a.fillMode === b.fillMode &&
    a.shapeFilled === b.shapeFilled &&
    a.symmetry === b.symmetry &&
    a.symmetryAxis2 === b.symmetryAxis2
  );
}

function sameView(a: ViewState, b: ViewState): boolean {
  return a.zoom === b.zoom && a.panX === b.panX && a.panY === b.panY && a.showGrid === b.showGrid;
}

function sameOnion(a: OnionSkinSettings, b: OnionSkinSettings): boolean {
  return a.enabled === b.enabled && a.before === b.before && a.after === b.after && a.opacity === b.opacity;
}

function sameBackground(a: PreviewBackground, b: PreviewBackground): boolean {
  if (a.kind === 'checker' || b.kind === 'checker') return a.kind === b.kind;
  return colorApi.equals(a.color, b.color);
}

function samePreview(a: PreviewSettings, b: PreviewSettings): boolean {
  return a.playing === b.playing && a.scale === b.scale && sameBackground(a.background, b.background);
}

function sameOutline(a: OutlineSettings, b: OutlineSettings): boolean {
  return a.placement === b.placement && a.neighbors === b.neighbors && colorApi.equals(a.color, b.color);
}

function sameReplace(a: ColorReplaceSettings, b: ColorReplaceSettings): boolean {
  return colorApi.equals(a.from, b.from) && colorApi.equals(a.to, b.to);
}

function sameEffects(a: EffectSettings, b: EffectSettings): boolean {
  return sameOutline(a.outline, b.outline) && sameReplace(a.replace, b.replace) && a.scope === b.scope;
}

/** 외곽선 설정 검사. 문제가 없으면 null, 있으면 알릴 문구 */
function outlineProblem(s: OutlineSettings): string | null {
  if (!PLACEMENTS.includes(s.placement)) return `외곽선 위치는 outside 또는 inside여야 합니다(받은 값 ${String(s.placement)}).`;
  if (!NEIGHBORHOODS.includes(s.neighbors)) return `외곽선 이웃은 4 또는 8이어야 합니다(받은 값 ${String(s.neighbors)}).`;
  if (!isColor(s.color)) return '외곽선 색의 RGBA 값은 0~255 사이 정수여야 합니다.';
  return null;
}

function scopeProblem(scope: EffectScope): string | null {
  return EFFECT_SCOPES.includes(scope) ? null : `알 수 없는 적용 범위입니다: ${String(scope)}`;
}

// ─────────────────────────────────────────────────────────────
// 공통 처리
// ─────────────────────────────────────────────────────────────

/**
 * 진행 중인 획(트랜잭션)을 스냅샷으로 되돌리고 끝낸다.
 * 히스토리의 cancel은 알림을 보내지 않으므로 렌더러가 되돌린 화소를 다시 그리도록 진행 중 알림을 보낸다.
 * 문서를 바꾸는 액션은 명령을 만들기 전에 이것을 불러야 한다. 명령 팩토리가 만든 시점의 셀을 붙잡는데,
 * 획 도중이면 아직 확정되지 않은 화소까지 붙잡기 때문이다(예: 획 도중 프레임 복제).
 */
function cancelStroke(store: EditorStore): boolean {
  const tx = store.history.activeTransaction();
  if (tx === null || !tx.isActive()) return false;
  tx.cancel();
  store.notifyLivePixels();
  return true;
}

/** 명령을 실행한다. 바꿀 것이 없어 팩토리가 null을 돌려줬으면 noop 결과 */
function execute(store: EditorStore, cmd: Command | null, noop: ActionResult): ActionResult {
  if (cmd === null) return noop;
  store.history.execute(cmd);
  return OK;
}

// 같은 문구가 반복돼도 새 알림으로 보이도록 저장소마다 마지막으로 낸 seq를 기억한다.
// notice.clear로 null이 된 뒤에도 seq가 되돌아가지 않아야 "마지막으로 본 seq"를 비교하는 패널이 새 알림을 놓치지 않는다
const lastNoticeSeq = new WeakMap<EditorStore, number>();

function showNotice(store: EditorStore, level: NoticeLevel, text: string): void {
  const prev = Math.max(lastNoticeSeq.get(store) ?? 0, store.getState().notice?.seq ?? 0);
  const seq = prev + 1;
  lastNoticeSeq.set(store, seq);
  store.set({ notice: { level, text, seq } });
}

/** ZOOM_LEVELS에서 zoom보다 큰(dir=1) 또는 작은(dir=-1) 첫 값. 끝이면 그대로(viewportApi.stepZoom과 같은 규칙) */
function stepZoom(zoom: number, dir: 1 | -1): number {
  if (dir === 1) {
    const larger = ZOOM_LEVELS.filter((z) => z > zoom);
    return larger.length > 0 ? Math.min(...larger) : zoom;
  }
  const smaller = ZOOM_LEVELS.filter((z) => z < zoom);
  return smaller.length > 0 ? Math.max(...smaller) : zoom;
}

// 획을 끝내고 처리할 액션. 문서를 바꾸거나 도구를 바꾸는 액션이다.
// 매핑 타입이라 CoreAction에 type이 늘면 여기서 타입 검사가 실패해 빠뜨리지 않는다
const ENDS_STROKE: { readonly [K in ActionType]: boolean } = {
  'tool.select': true,
  'toolOptions.set': false,
  'color.setPrimary': false,
  'color.setSecondary': false,
  'color.swap': false,
  'edit.undo': true,
  'edit.redo': true,
  'selection.set': false,
  'selection.selectAll': false,
  'selection.clear': false,
  'selection.delete': true,
  'document.new': true,
  'document.replace': true,
  'document.rename': true,
  'layer.add': true,
  'layer.remove': true,
  'layer.move': true,
  'layer.select': false,
  'layer.setProps': true,
  'frame.add': true,
  'frame.duplicate': true,
  'frame.remove': true,
  'frame.move': true,
  'frame.select': false,
  'frame.prev': false,
  'frame.next': false,
  'frame.setDuration': true,
  'palette.add': true,
  'palette.remove': true,
  'palette.move': true,
  'palette.update': true,
  'palette.set': true,
  'view.set': false,
  'view.zoomIn': false,
  'view.zoomOut': false,
  'view.toggleGrid': false,
  'hover.set': false,
  'onion.toggle': false,
  'onion.set': false,
  'preview.togglePlay': false,
  'preview.set': false,
  'effects.set': false,
  'outline.apply': true,
  'colorReplace.apply': true,
  'notice.show': false,
  'notice.clear': false,
};

const STROKE_ENDING_TYPES: ReadonlySet<string> = new Set(
  Object.entries(ENDS_STROKE)
    .filter(([, ends]) => ends)
    .map(([type]) => type),
);

function endsStroke(type: string): boolean {
  return STROKE_ENDING_TYPES.has(type);
}

// ─────────────────────────────────────────────────────────────
// 도구·색
// ─────────────────────────────────────────────────────────────

function selectTool(store: EditorStore, tool: ToolId): ActionResult {
  if (!TOOL_IDS.includes(tool)) return fail(`알 수 없는 도구입니다: ${String(tool)}`);
  if (store.getState().tool === tool) return done('이미 선택된 도구입니다');
  store.set({ tool });
  return OK;
}

function setToolOptions(store: EditorStore, patch: Partial<ToolOptions>): ActionResult {
  if (typeof patch !== 'object' || patch === null) return fail('도구 옵션 값이 없습니다.');
  const cur = store.getState().toolOptions;
  if (patch.brushSize !== undefined && !BRUSH_SIZES.includes(patch.brushSize)) {
    return fail(`브러시 크기는 1~4여야 합니다(받은 값 ${String(patch.brushSize)}).`);
  }
  if (patch.fillMode !== undefined && !FILL_MODES.includes(patch.fillMode)) {
    return fail(`알 수 없는 채우기 방식입니다: ${String(patch.fillMode)}`);
  }
  for (const flag of [patch.pixelPerfect, patch.shapeFilled, patch.symmetry]) {
    if (flag !== undefined && typeof flag !== 'boolean') return fail('켜고 끄는 옵션 값은 true 또는 false여야 합니다.');
  }
  if (patch.symmetryAxis2 !== undefined && patch.symmetryAxis2 !== null && !Number.isInteger(patch.symmetryAxis2)) {
    return fail(`대칭 축 값은 정수여야 합니다(받은 값 ${String(patch.symmetryAxis2)}).`);
  }
  const next: ToolOptions = {
    brushSize: patch.brushSize ?? cur.brushSize,
    pixelPerfect: patch.pixelPerfect ?? cur.pixelPerfect,
    fillMode: patch.fillMode ?? cur.fillMode,
    shapeFilled: patch.shapeFilled ?? cur.shapeFilled,
    symmetry: patch.symmetry ?? cur.symmetry,
    symmetryAxis2: patch.symmetryAxis2 === undefined ? cur.symmetryAxis2 : patch.symmetryAxis2,
  };
  if (sameToolOptions(cur, next)) return done(NO_CHANGE);
  store.set({ toolOptions: next });
  return OK;
}

function setColor(store: EditorStore, which: 'primary' | 'secondary', color: RGBA): ActionResult {
  if (!isColor(color)) return fail('색의 RGBA 값은 0~255 사이 정수여야 합니다.');
  const cur = which === 'primary' ? store.getState().primary : store.getState().secondary;
  if (colorApi.equals(cur, color)) return done(NO_CHANGE);
  store.set(which === 'primary' ? { primary: copyColor(color) } : { secondary: copyColor(color) });
  return OK;
}

// ─────────────────────────────────────────────────────────────
// 선택 영역
// ─────────────────────────────────────────────────────────────

function setSelection(store: EditorStore, rect: Rect | null): ActionResult {
  const s = store.getState();
  let next: Rect | null = null;
  if (rect !== null) {
    if (!isIntRect(rect)) return fail('선택 영역 좌표와 크기는 정수여야 합니다.');
    next = bufferApi.clipRect(rect, s.doc.width, s.doc.height);
  }
  if (sameRect(s.selection, next)) return done(NO_CHANGE);
  store.set({ selection: next });
  if (rect !== null && next === null) return done('선택 영역이 문서와 겹치지 않아 선택을 풀었습니다');
  return OK;
}

function deleteSelection(store: EditorStore): ActionResult {
  const s = store.getState();
  const sel = s.selection;
  if (sel === null) return fail('선택 영역이 없습니다');
  const frame = s.doc.frames[s.activeFrame];
  const tx = store.history.beginTransaction('선택 영역 지우기');
  let cmd: Command | null;
  try {
    bufferApi.clearRect(tx.cel(s.activeLayerId, frame.id), sel);
    cmd = tx.commit();
  } catch (err) {
    tx.cancel();
    throw err;
  }
  return cmd === null ? done(NO_PIXEL_CHANGE) : OK;
}

// ─────────────────────────────────────────────────────────────
// 문서
// ─────────────────────────────────────────────────────────────

function newDocument(store: EditorStore, action: ActionOf<'document.new'>): ActionResult {
  let doc: PixelDocument;
  try {
    doc = documentApi.create(action.options);
  } catch (err) {
    // 크기가 범위 밖이면 RangeError. 현재 문서는 그대로 둔다
    return fail(errorMessage(err));
  }
  store.replaceDocument(doc);
  return OK;
}

function replaceDocument(store: EditorStore, action: ActionOf<'document.replace'>): ActionResult {
  const errors = documentApi.validate(action.doc);
  if (errors.length > 0) {
    const more = errors.length > 1 ? ` 외 ${errors.length - 1}건` : '';
    return fail(`문서를 열 수 없습니다: ${errors[0]}${more}`);
  }
  store.replaceDocument(action.doc);
  return OK;
}

function renameDocument(store: EditorStore, name: string): ActionResult {
  if (typeof name !== 'string' || name.trim() === '') return fail('문서 이름이 비어 있습니다');
  return execute(store, commandsApi.rename(store.getState().doc, name), done(NO_CHANGE));
}

// ─────────────────────────────────────────────────────────────
// 레이어
// ─────────────────────────────────────────────────────────────

function hasLayer(store: EditorStore, layerId: LayerId): boolean {
  return documentApi.layerIndex(store.getState().doc, layerId) >= 0;
}

function addLayer(store: EditorStore): ActionResult {
  const s = store.getState();
  const doc = s.doc;
  const before = new Set(doc.layers.map((l) => l.id));
  // 활성 레이어 바로 위(인덱스 + 1). 0번이 맨 아래다
  const at = documentApi.layerIndex(doc, s.activeLayerId) + 1;
  store.history.execute(commandsApi.addLayer(doc, at));
  const added = doc.layers.find((l) => !before.has(l.id));
  if (added !== undefined) store.set({ activeLayerId: added.id });
  return OK;
}

function removeLayer(store: EditorStore, action: ActionOf<'layer.remove'>): ActionResult {
  const s = store.getState();
  const layerId = action.layerId ?? s.activeLayerId;
  if (!hasLayer(store, layerId)) return fail(`레이어 '${layerId}'가 문서에 없습니다`);
  return execute(store, commandsApi.removeLayer(s.doc, layerId), fail('마지막 레이어는 삭제할 수 없습니다'));
}

function moveLayer(store: EditorStore, action: ActionOf<'layer.move'>): ActionResult {
  if (!hasLayer(store, action.layerId)) return fail(`레이어 '${action.layerId}'가 문서에 없습니다`);
  if (!Number.isInteger(action.toIndex)) return fail(`레이어 위치는 정수여야 합니다(받은 값 ${String(action.toIndex)}).`);
  return execute(store, commandsApi.moveLayer(store.getState().doc, action.layerId, action.toIndex), done(SAME_POSITION));
}

function selectLayer(store: EditorStore, layerId: LayerId): ActionResult {
  if (!hasLayer(store, layerId)) return fail(`레이어 '${layerId}'가 문서에 없습니다`);
  if (store.getState().activeLayerId === layerId) return done(NO_CHANGE);
  store.set({ activeLayerId: layerId });
  return OK;
}

function setLayerProps(store: EditorStore, action: ActionOf<'layer.setProps'>): ActionResult {
  const s = store.getState();
  const layerId = action.layerId ?? s.activeLayerId;
  if (!hasLayer(store, layerId)) return fail(`레이어 '${layerId}'가 문서에 없습니다`);
  const p = action.props;
  if (typeof p !== 'object' || p === null) return fail('레이어 속성 값이 없습니다.');
  if (p.name !== undefined && typeof p.name !== 'string') return fail('레이어 이름은 문자열이어야 합니다.');
  if (p.visible !== undefined && typeof p.visible !== 'boolean') return fail('표시 여부는 true 또는 false여야 합니다.');
  if (p.opacity !== undefined && !Number.isFinite(p.opacity)) return fail('불투명도는 0~1 사이 숫자여야 합니다.');
  return execute(store, commandsApi.setLayerProps(s.doc, layerId, p), done(NO_CHANGE));
}

// ─────────────────────────────────────────────────────────────
// 프레임
// ─────────────────────────────────────────────────────────────

function addFrame(store: EditorStore): ActionResult {
  const s = store.getState();
  const i = s.activeFrame;
  // 새 프레임은 활성 프레임 뒤에, 같은 시간으로 넣는다(같은 속도의 동작을 이어 그리는 경우가 많다)
  store.history.execute(commandsApi.addFrame(s.doc, i + 1, s.doc.frames[i].duration));
  store.set({ activeFrame: i + 1 });
  return OK;
}

function duplicateFrame(store: EditorStore): ActionResult {
  const s = store.getState();
  const i = s.activeFrame;
  store.history.execute(commandsApi.duplicateFrame(s.doc, i));
  store.set({ activeFrame: i + 1 });
  return OK;
}

function removeFrame(store: EditorStore, action: ActionOf<'frame.remove'>): ActionResult {
  const s = store.getState();
  const index = action.index ?? s.activeFrame;
  if (!isIndex(index, s.doc.frames.length)) return fail(`프레임 ${String(index)}이 문서에 없습니다`);
  const cmd = commandsApi.removeFrame(s.doc, index);
  if (cmd === null) return fail('마지막 프레임은 삭제할 수 없습니다');
  store.history.execute(cmd);
  // 활성 프레임보다 앞 프레임을 지우면 활성 프레임이 한 칸 앞으로 당겨진다. 같은 프레임을 계속 가리키게 한다
  if (index < s.activeFrame) store.set({ activeFrame: s.activeFrame - 1 });
  return OK;
}

function moveFrame(store: EditorStore, action: ActionOf<'frame.move'>): ActionResult {
  const doc = store.getState().doc;
  if (!isIndex(action.from, doc.frames.length)) return fail(`프레임 ${String(action.from)}이 문서에 없습니다`);
  if (!Number.isInteger(action.to)) return fail(`프레임 위치는 정수여야 합니다(받은 값 ${String(action.to)}).`);
  const movedId = doc.frames[action.from].id;
  const cmd = commandsApi.moveFrame(doc, action.from, action.to);
  if (cmd === null) return done(SAME_POSITION);
  store.history.execute(cmd);
  // 활성 프레임은 옮긴 프레임을 따라간다
  store.set({ activeFrame: documentApi.frameIndex(doc, movedId) });
  return OK;
}

function selectFrame(store: EditorStore, index: number): ActionResult {
  const s = store.getState();
  if (!isIndex(index, s.doc.frames.length)) return fail(`프레임 ${String(index)}이 문서에 없습니다`);
  if (s.activeFrame === index) return done(NO_CHANGE);
  store.set({ activeFrame: index });
  return OK;
}

/** 처음·끝에서 반대쪽으로 넘어간다 */
function stepFrame(store: EditorStore, dir: 1 | -1): ActionResult {
  const s = store.getState();
  const n = s.doc.frames.length;
  if (n <= 1) return done('프레임이 하나뿐입니다');
  store.set({ activeFrame: (s.activeFrame + dir + n) % n });
  return OK;
}

function setFrameDuration(store: EditorStore, action: ActionOf<'frame.setDuration'>): ActionResult {
  const s = store.getState();
  const index = action.index ?? s.activeFrame;
  if (!isIndex(index, s.doc.frames.length)) return fail(`프레임 ${String(index)}이 문서에 없습니다`);
  if (!Number.isFinite(action.ms)) return fail(`프레임 시간은 숫자여야 합니다(받은 값 ${String(action.ms)}).`);
  return execute(store, commandsApi.setFrameDuration(s.doc, index, action.ms), done(NO_CHANGE));
}

// ─────────────────────────────────────────────────────────────
// 팔레트: 모든 변경을 commandsApi.setPalette 하나로 처리해 각각 실행 취소 한 단계가 된다
// ─────────────────────────────────────────────────────────────

function setPalette(store: EditorStore, colors: readonly RGBA[]): ActionResult {
  return execute(store, commandsApi.setPalette(store.getState().doc, colors), done(NO_CHANGE));
}

function paletteAdd(store: EditorStore, color: RGBA): ActionResult {
  if (!isColor(color)) return fail('색의 RGBA 값은 0~255 사이 정수여야 합니다.');
  const palette = store.getState().doc.palette;
  if (palette.some((c) => colorApi.equals(c, color))) {
    // 패널은 결과 문구를 따로 보이지 않으므로 상태 표시줄 알림으로도 알린다
    showNotice(store, 'info', ALREADY_IN_PALETTE);
    return done(ALREADY_IN_PALETTE);
  }
  return setPalette(store, [...palette, copyColor(color)]);
}

function paletteRemove(store: EditorStore, index: number): ActionResult {
  const palette = store.getState().doc.palette;
  if (!isIndex(index, palette.length)) return fail(`팔레트에 ${String(index)}번 색이 없습니다`);
  return setPalette(
    store,
    palette.filter((_, i) => i !== index),
  );
}

function paletteMove(store: EditorStore, from: number, to: number): ActionResult {
  const palette = store.getState().doc.palette;
  if (!isIndex(from, palette.length)) return fail(`팔레트에 ${String(from)}번 색이 없습니다`);
  if (!Number.isInteger(to)) return fail(`팔레트 위치는 정수여야 합니다(받은 값 ${String(to)}).`);
  // to는 옮긴 뒤 색이 놓일 인덱스다(frame.move·layer.move와 같다)
  const target = clamp(to, 0, palette.length - 1);
  if (target === from) return done(SAME_POSITION);
  const next = palette.slice();
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return setPalette(store, next);
}

function paletteUpdate(store: EditorStore, index: number, color: RGBA): ActionResult {
  const palette = store.getState().doc.palette;
  if (!isIndex(index, palette.length)) return fail(`팔레트에 ${String(index)}번 색이 없습니다`);
  if (!isColor(color)) return fail('색의 RGBA 값은 0~255 사이 정수여야 합니다.');
  const next = palette.slice();
  next[index] = copyColor(color);
  return setPalette(store, next);
}

function paletteSet(store: EditorStore, colors: readonly RGBA[]): ActionResult {
  if (!Array.isArray(colors)) return fail('팔레트 색 목록이 배열이 아닙니다.');
  const bad = colors.findIndex((c) => !isColor(c));
  if (bad >= 0) return fail(`팔레트 ${bad}번 색의 RGBA 값은 0~255 사이 정수여야 합니다.`);
  return setPalette(store, colors);
}

// ─────────────────────────────────────────────────────────────
// 보기·hover·어니언 스킨·미리보기
// ─────────────────────────────────────────────────────────────

function setView(store: EditorStore, patch: Partial<ViewState>): ActionResult {
  if (typeof patch !== 'object' || patch === null) return fail('보기 설정 값이 없습니다.');
  const cur = store.getState().view;
  if (patch.zoom !== undefined && !ZOOM_LEVELS.includes(patch.zoom)) {
    return fail(`줌 ${String(patch.zoom)}은 지원하지 않는 배율입니다(${ZOOM_LEVELS.join(', ')} 중 하나).`);
  }
  if (patch.panX !== undefined && !Number.isFinite(patch.panX)) return fail('panX는 숫자여야 합니다.');
  if (patch.panY !== undefined && !Number.isFinite(patch.panY)) return fail('panY는 숫자여야 합니다.');
  if (patch.showGrid !== undefined && typeof patch.showGrid !== 'boolean') return fail('격자 표시는 true 또는 false여야 합니다.');
  const next: ViewState = {
    zoom: patch.zoom ?? cur.zoom,
    // pan은 장치 화소 단위 정수다
    panX: patch.panX === undefined ? cur.panX : roundInt(patch.panX),
    panY: patch.panY === undefined ? cur.panY : roundInt(patch.panY),
    showGrid: patch.showGrid ?? cur.showGrid,
  };
  if (sameView(cur, next)) return done(NO_CHANGE);
  store.set({ view: next });
  return OK;
}

/** 가운데 기준 확대: pan' = round(pan × z'/z) */
function zoomStep(store: EditorStore, dir: 1 | -1): ActionResult {
  const view = store.getState().view;
  const z = view.zoom;
  const nz = stepZoom(z, dir);
  if (nz === z) return done(dir === 1 ? '가장 큰 배율입니다' : '가장 작은 배율입니다');
  store.set({
    view: {
      ...view,
      zoom: nz,
      panX: roundInt((view.panX * nz) / z),
      panY: roundInt((view.panY * nz) / z),
    },
  });
  return OK;
}

function setHover(store: EditorStore, point: Point | null): ActionResult {
  let next: Point | null = null;
  if (point !== null) {
    if (typeof point !== 'object' || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return fail('hover 좌표는 숫자여야 합니다.');
    }
    next = { x: floorInt(point.x), y: floorInt(point.y) };
  }
  // 포인터가 같은 화소 안에서 움직일 때마다 알림이 가지 않게 한다
  if (samePoint(store.getState().hover, next)) return done(NO_CHANGE);
  store.set({ hover: next });
  return OK;
}

function setOnion(store: EditorStore, patch: Partial<OnionSkinSettings>): ActionResult {
  if (typeof patch !== 'object' || patch === null) return fail('어니언 스킨 설정 값이 없습니다.');
  const cur = store.getState().onion;
  if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') return fail('어니언 스킨 켜기는 true 또는 false여야 합니다.');
  for (const v of [patch.before, patch.after, patch.opacity]) {
    if (v !== undefined && !Number.isFinite(v)) return fail('어니언 스킨 장 수와 불투명도는 숫자여야 합니다.');
  }
  const next: OnionSkinSettings = {
    enabled: patch.enabled ?? cur.enabled,
    before: patch.before === undefined ? cur.before : clamp(roundInt(patch.before), 0, MAX_ONION_FRAMES),
    after: patch.after === undefined ? cur.after : clamp(roundInt(patch.after), 0, MAX_ONION_FRAMES),
    opacity: patch.opacity === undefined ? cur.opacity : clamp(patch.opacity, 0, 1),
  };
  if (sameOnion(cur, next)) return done(NO_CHANGE);
  store.set({ onion: next });
  return OK;
}

function setPreview(store: EditorStore, patch: Partial<PreviewSettings>): ActionResult {
  if (typeof patch !== 'object' || patch === null) return fail('미리보기 설정 값이 없습니다.');
  const cur = store.getState().preview;
  if (patch.playing !== undefined && typeof patch.playing !== 'boolean') return fail('재생 여부는 true 또는 false여야 합니다.');
  if (patch.scale !== undefined && !PREVIEW_SCALES.includes(patch.scale)) {
    return fail(`미리보기 배율은 ${PREVIEW_SCALES.join(', ')} 중 하나여야 합니다(받은 값 ${String(patch.scale)}).`);
  }
  let background: PreviewBackground = cur.background;
  const bg = patch.background;
  if (bg !== undefined) {
    if (typeof bg !== 'object' || bg === null) return fail('미리보기 배경 값이 없습니다.');
    if (bg.kind === 'checker') background = { kind: 'checker' };
    else if (bg.kind === 'color' && isColor(bg.color)) background = { kind: 'color', color: copyColor(bg.color) };
    else return fail('미리보기 배경은 체커보드 또는 올바른 RGBA 색이어야 합니다.');
  }
  const next: PreviewSettings = {
    playing: patch.playing ?? cur.playing,
    background,
    scale: patch.scale ?? cur.scale,
  };
  if (samePreview(cur, next)) return done(NO_CHANGE);
  store.set({ preview: next });
  return OK;
}

// ─────────────────────────────────────────────────────────────
// 효과: 외곽선·색 교체
// ─────────────────────────────────────────────────────────────

function setEffects(store: EditorStore, patch: Partial<EffectSettings>): ActionResult {
  if (typeof patch !== 'object' || patch === null) return fail('효과 설정 값이 없습니다.');
  const cur = store.getState().effects;
  let outline = cur.outline;
  if (patch.outline !== undefined) {
    const problem = typeof patch.outline === 'object' && patch.outline !== null ? outlineProblem(patch.outline) : '외곽선 설정 값이 없습니다.';
    if (problem !== null) return fail(problem);
    outline = { placement: patch.outline.placement, neighbors: patch.outline.neighbors, color: copyColor(patch.outline.color) };
  }
  let replace = cur.replace;
  if (patch.replace !== undefined) {
    if (typeof patch.replace !== 'object' || patch.replace === null || !isColor(patch.replace.from) || !isColor(patch.replace.to)) {
      return fail('색 교체의 두 색은 0~255 사이 정수 RGBA여야 합니다.');
    }
    replace = { from: copyColor(patch.replace.from), to: copyColor(patch.replace.to) };
  }
  if (patch.scope !== undefined) {
    const problem = scopeProblem(patch.scope);
    if (problem !== null) return fail(problem);
  }
  const next: EffectSettings = { outline, replace, scope: patch.scope ?? cur.scope };
  if (sameEffects(cur, next)) return done(NO_CHANGE);
  store.set({ effects: next });
  return OK;
}

function applyOutline(store: EditorStore, action: ActionOf<'outline.apply'>): ActionResult {
  const s = store.getState();
  const o: Partial<OutlineSettings> = action.options ?? {};
  const settings: OutlineSettings = {
    placement: o.placement ?? s.effects.outline.placement,
    neighbors: o.neighbors ?? s.effects.outline.neighbors,
    color: o.color ?? s.effects.outline.color,
  };
  const problem = outlineProblem(settings);
  if (problem !== null) return fail(problem);
  const scope = action.scope ?? s.effects.scope;
  const scopeErr = scopeProblem(scope);
  if (scopeErr !== null) return fail(scopeErr);

  const targets = effectsApi.scopeTargets(s.doc, scope, s.activeLayerId, s.activeFrame);
  const r = effectsApi.applyOutline(store.history, targets, {
    placement: settings.placement,
    neighbors: settings.neighbors,
    color: copyColor(settings.color),
    // 선택 영역이 있으면 그 안에서만 판정하고 칠한다
    clip: s.selection,
  });

  if (r.clipped > 0) {
    // 외곽선 두 겹이 사방 2화소를 차지하므로 캐릭터가 가장자리에 닿으면 잘린다. 사용자가 캔버스를 키우도록 알린다
    const text = `외곽선 ${r.clipped}화소가 캔버스 밖으로 잘렸습니다`;
    showNotice(store, 'warn', text);
    return done(r.command === null ? NO_PIXEL_CHANGE : text);
  }
  if (r.command === null) {
    showNotice(store, 'info', NO_PIXEL_CHANGE);
    return done(NO_PIXEL_CHANGE);
  }
  // 다른 프레임에 적용하면 화면에 바로 보이지 않으므로 결과를 알린다
  showNotice(store, 'info', `외곽선 ${r.painted}화소를 칠했습니다`);
  return OK;
}

function applyColorReplace(store: EditorStore, action: ActionOf<'colorReplace.apply'>): ActionResult {
  const s = store.getState();
  const from = action.from ?? s.effects.replace.from;
  const to = action.to ?? s.effects.replace.to;
  if (!isColor(from) || !isColor(to)) return fail('색 교체의 두 색은 0~255 사이 정수 RGBA여야 합니다.');
  if (colorApi.equals(from, to)) return fail('바꿀 색과 새 색이 같습니다');
  const scope = action.scope ?? s.effects.scope;
  const scopeErr = scopeProblem(scope);
  if (scopeErr !== null) return fail(scopeErr);

  const targets = effectsApi.scopeTargets(s.doc, scope, s.activeLayerId, s.activeFrame);
  const r = effectsApi.applyColorReplace(store.history, targets, copyColor(from), copyColor(to), s.selection);
  if (r.command === null) {
    showNotice(store, 'info', NO_PIXEL_CHANGE);
    return done(NO_PIXEL_CHANGE);
  }
  showNotice(store, 'info', `색 ${r.count}화소를 바꿨습니다`);
  return OK;
}

// ─────────────────────────────────────────────────────────────
// 알림
// ─────────────────────────────────────────────────────────────

function noticeShow(store: EditorStore, level: NoticeLevel, text: string): ActionResult {
  if (!NOTICE_LEVELS.includes(level)) return fail(`알 수 없는 알림 수준입니다: ${String(level)}`);
  if (typeof text !== 'string') return fail('알림 문구는 문자열이어야 합니다.');
  showNotice(store, level, text);
  return OK;
}

// ─────────────────────────────────────────────────────────────
// 진입점
// ─────────────────────────────────────────────────────────────

/** never 검사에 걸린 값을 알림 문구로 바꾼다. 타입 밖 값(디버그 훅의 JSON 등)이 실제로 들어올 수 있다 */
function describeUnknown(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'type' in value) return String(value.type);
  return String(value);
}

function handle(store: EditorStore, action: CoreAction): ActionResult {
  const s = store.getState();
  switch (action.type) {
    case 'tool.select':
      return selectTool(store, action.tool);
    case 'toolOptions.set':
      return setToolOptions(store, action.patch);
    case 'color.setPrimary':
      return setColor(store, 'primary', action.color);
    case 'color.setSecondary':
      return setColor(store, 'secondary', action.color);
    case 'color.swap':
      store.set({ primary: s.secondary, secondary: s.primary });
      return OK;
    case 'edit.undo':
      return store.history.undo() ? OK : fail('되돌릴 기록이 없습니다');
    case 'edit.redo':
      return store.history.redo() ? OK : fail('다시 실행할 기록이 없습니다');
    case 'selection.set':
      return setSelection(store, action.rect);
    case 'selection.selectAll':
      return setSelection(store, { x: 0, y: 0, w: s.doc.width, h: s.doc.height });
    case 'selection.clear':
      return setSelection(store, null);
    case 'selection.delete':
      return deleteSelection(store);
    case 'document.new':
      return newDocument(store, action);
    case 'document.replace':
      return replaceDocument(store, action);
    case 'document.rename':
      return renameDocument(store, action.name);
    case 'layer.add':
      return addLayer(store);
    case 'layer.remove':
      return removeLayer(store, action);
    case 'layer.move':
      return moveLayer(store, action);
    case 'layer.select':
      return selectLayer(store, action.layerId);
    case 'layer.setProps':
      return setLayerProps(store, action);
    case 'frame.add':
      return addFrame(store);
    case 'frame.duplicate':
      return duplicateFrame(store);
    case 'frame.remove':
      return removeFrame(store, action);
    case 'frame.move':
      return moveFrame(store, action);
    case 'frame.select':
      return selectFrame(store, action.index);
    case 'frame.prev':
      return stepFrame(store, -1);
    case 'frame.next':
      return stepFrame(store, 1);
    case 'frame.setDuration':
      return setFrameDuration(store, action);
    case 'palette.add':
      return paletteAdd(store, action.color);
    case 'palette.remove':
      return paletteRemove(store, action.index);
    case 'palette.move':
      return paletteMove(store, action.from, action.to);
    case 'palette.update':
      return paletteUpdate(store, action.index, action.color);
    case 'palette.set':
      return paletteSet(store, action.colors);
    case 'view.set':
      return setView(store, action.patch);
    case 'view.zoomIn':
      return zoomStep(store, 1);
    case 'view.zoomOut':
      return zoomStep(store, -1);
    case 'view.toggleGrid':
      store.set({ view: { ...s.view, showGrid: !s.view.showGrid } });
      return OK;
    case 'hover.set':
      return setHover(store, action.point);
    case 'onion.toggle':
      store.set({ onion: { ...s.onion, enabled: !s.onion.enabled } });
      return OK;
    case 'onion.set':
      return setOnion(store, action.patch);
    case 'preview.togglePlay':
      store.set({ preview: { ...s.preview, playing: !s.preview.playing } });
      return OK;
    case 'preview.set':
      return setPreview(store, action.patch);
    case 'effects.set':
      return setEffects(store, action.patch);
    case 'outline.apply':
      return applyOutline(store, action);
    case 'colorReplace.apply':
      return applyColorReplace(store, action);
    case 'notice.show':
      return noticeShow(store, action.level, action.text);
    case 'notice.clear':
      if (s.notice === null) return done(NO_CHANGE);
      store.set({ notice: null });
      return OK;
    default: {
      // CoreAction에 type이 늘었는데 case를 빠뜨리면 여기서 타입 검사가 실패한다
      const unhandled: never = action;
      return fail(`알 수 없는 액션입니다: ${describeUnknown(unhandled)}`);
    }
  }
}

function apply(store: EditorStore, action: CoreAction): ActionResult {
  try {
    // 문서·도구를 바꾸는 액션은 진행 중인 획을 먼저 끝낸다(tool.select, 획 도중 실행 취소 등)
    if (endsStroke(action.type)) cancelStroke(store);
    return handle(store, action);
  } catch (err) {
    return fail(errorMessage(err));
  }
}

export const actionsApi: ActionsApi = { apply };
