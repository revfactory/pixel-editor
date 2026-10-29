// 개발 모드 디버그 훅(window.__pxe). 조립 코드(main.ts)가 import.meta.env.DEV일 때만 동적 import로 설치한다.
// QA·UX 자동화가 상태를 읽고 시나리오를 준비하는 데 쓴다. 문서 변경은 실제 도구·액션·히스토리 트랜잭션 경로로만 한다.
// 그래야 자동화가 확인한 결과가 사용자가 마우스로 만든 결과와 같고 실행 취소에도 들어간다.
// 전역 객체는 직접 참조하지 않고 install의 target에만 붙인다(Node 테스트에서 일반 객체로 검사한다).
// (버전 2) MCP 서버의 헤드리스 대상(Node)도 이 훅을 설치해 쓰므로 DOM·캔버스·import.meta를 쓰지 않는다.
// (버전 3) stroke·drawPixelMap은 사람이 긋는 중인 획이 있으면 거부한다. 새 트랜잭션을 열면 히스토리가 그 획을 조용히 취소하기 때문이다(N7).
import { bufferApi } from '../core/buffer';
import { colorApi } from '../core/color';
import { compositeApi } from '../core/composite';
import { documentApi } from '../core/document';
import type {
  Action,
  ActionResult,
  ActionType,
  EditorState,
  HexColor,
  Layer,
  PaletteFormat,
  PixelBuffer,
  PixelDocument,
  Point,
  RGBA,
  ToolId,
} from '../core/types';
import { base64Api } from '../io/base64';
import { exportApi } from '../io/export';
import { fileNameApi } from '../io/filename';
import { paletteFilesApi } from '../io/palette-files';
import { projectApi } from '../io/project';
import type { AsepriteSheetJson, SpriteSheetOptions } from '../io/types';
import { viewportApi } from '../render/viewport';
import type { PointerInput } from '../tools/types';
import { drawPixelMap as drawPixelMapImpl, readPixelMap as readPixelMapImpl } from './pixel-map';
import type { ResolvedCel } from './pixel-map';
import { previewImage as previewImageImpl } from './preview-image';
import { DEBUG_AUTOSAVE_NONE, DEBUG_RUN_BLOCKED_TYPES, HOOK_STROKE_ACTIVE_MESSAGE, PXE_HOOK_VERSION } from './types';
import type {
  AlphaStats,
  CelRef,
  DebugApi,
  DebugAutosave,
  DebugDeps,
  DebugSummary,
  DebugTarget,
  LoadProjectOptions,
  PixelMapDrawInput,
  PixelMapDrawResult,
  PixelMapReadOptions,
  PixelMapReadResult,
  PreviewImage,
  PreviewImageOptions,
  PxeDebugApi,
  SaveProjectOptions,
  StrokeOptions,
} from './types';

/** 차단한 액션 대신 쓸 훅 함수. 계약 DEBUG_RUN_BLOCKED_TYPES의 type마다 하나 */
const BLOCKED_ALTERNATIVES: Readonly<Partial<Record<ActionType, string>>> = {
  'file.new': "run({ type: 'document.new', options: { width, height } })",
  'file.open': 'loadProject(text)',
  'file.save': 'saveProject()',
  'file.exportPng': 'exportPng(opts)',
  'file.exportSheet': 'exportSheet(opts)',
  'palette.import': 'loadPalette(text, format)',
  'palette.export': 'savePalette(format)',
};

const PALETTE_FORMATS: readonly PaletteFormat[] = ['hex', 'gpl'];
const SHEET_DEFAULTS: SpriteSheetOptions = { scale: 1, layout: { kind: 'horizontal' }, padding: 0 };

function fail(message: string): ActionResult {
  return { ok: false, message };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 차단 대상이면 대신 쓸 함수를 알려 주는 문구, 아니면 null */
function blockedMessage(type: ActionType): string | null {
  if (!DEBUG_RUN_BLOCKED_TYPES.some((t) => t === type)) return null;
  const alt = BLOCKED_ALTERNATIVES[type];
  const hint = alt === undefined ? '파일 입출력 전용 함수를 쓰세요' : `대신 __pxe.${alt}를 쓰세요`;
  return `${type}은(는) 파일 선택 창이나 대화상자를 열어 자동화를 멈추게 하므로 디버그 훅에서 실행하지 않습니다. ${hint}.`;
}

/**
 * 디스패처 결과를 동기 결과로 받는다. 계약상 CoreAction은 actionsApi.apply로 가서 동기 결과가 오지만,
 * Promise가 오면 적용 여부를 바로 알 수 없으므로 성공으로 꾸미지 않고 그 사실을 알린다
 */
function syncResult(r: ActionResult | Promise<ActionResult>): ActionResult {
  if (r instanceof Promise) {
    r.catch(() => undefined);
    return fail('디스패처가 Promise를 돌려줘 결과를 바로 알 수 없습니다. summary()로 상태를 확인하세요.');
  }
  return r;
}

function isIndex(v: unknown, length: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < length;
}

function isIntPoint(p: unknown): p is Point {
  return (
    typeof p === 'object' &&
    p !== null &&
    'x' in p &&
    'y' in p &&
    typeof p.x === 'number' &&
    typeof p.y === 'number' &&
    Number.isInteger(p.x) &&
    Number.isInteger(p.y)
  );
}

/** 셀 지정 해석. 잘못된 지정이면 이유 문구(getPixel은 null로, 나머지는 Error로 바꾼다) */
function resolveCel(state: EditorState, at: CelRef | undefined): ResolvedCel | string {
  const doc = state.doc;
  if (at !== undefined && (typeof at !== 'object' || at === null)) return `셀 지정이 객체가 아닙니다: ${String(at)}`;
  const layerRef = at?.layer ?? state.activeLayerId;
  let layer: Layer | undefined;
  if (typeof layerRef === 'number') {
    // 숫자는 아래(0)부터 센 인덱스다. 레이어 패널은 위에서부터 보여 주므로 순서를 헷갈리지 않게 계약을 따른다
    if (!isIndex(layerRef, doc.layers.length)) {
      return `레이어 인덱스 ${layerRef}는 0~${doc.layers.length - 1} 범위를 벗어납니다.`;
    }
    layer = doc.layers[layerRef];
  } else if (typeof layerRef === 'string') {
    layer = documentApi.findLayer(doc, layerRef);
    if (layer === undefined) return `레이어 '${layerRef}'가 문서에 없습니다.`;
  } else {
    return `레이어 지정은 인덱스나 id여야 합니다: ${String(layerRef)}`;
  }
  const frameIndex = at?.frame ?? state.activeFrame;
  if (!isIndex(frameIndex, doc.frames.length)) {
    return `프레임 인덱스 ${String(frameIndex)}는 0~${doc.frames.length - 1} 범위를 벗어납니다.`;
  }
  try {
    return { layer, frameIndex, cel: documentApi.getCel(doc, layer.id, doc.frames[frameIndex].id) };
  } catch (err) {
    return errorText(err);
  }
}

function inDoc(doc: PixelDocument, x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < doc.width && y < doc.height;
}

function pixelHex(buf: PixelBuffer, x: number, y: number): HexColor {
  return colorApi.toHex(bufferApi.get(buf, x, y));
}

function countAlpha(buf: PixelBuffer, out: { transparent: number; opaque: number; partial: number }): void {
  const d = buf.data;
  for (let i = 3; i < d.length; i += 4) {
    const a = d[i];
    if (a === 0) out.transparent++;
    else if (a === 255) out.opaque++;
    else out.partial++;
  }
}

/** RGBA 네 값을 32비트 키로 묶어 센다. 화소마다 문자열을 만들지 않기 위해서다 */
function countColors(buf: PixelBuffer, counts: Map<number, number>): void {
  const d = buf.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const key = ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
}

function colorOfKey(key: number): RGBA {
  return { r: (key >>> 24) & 255, g: (key >>> 16) & 255, b: (key >>> 8) & 255, a: key & 255 };
}

function createDebugApi(deps: DebugDeps): PxeDebugApi {
  const state = (): EditorState => deps.store.getState();

  function celOrThrow(at: CelRef | undefined): ResolvedCel {
    const r = resolveCel(state(), at);
    if (typeof r === 'string') throw new Error(r);
    return r;
  }

  /** 사람이 화면에서 긋는 중인 획(활성 트랜잭션)이 있는지. history는 문서를 바꾸면 새 객체라 매번 getter로 읽는다 */
  function strokeActive(): boolean {
    return deps.store.history.activeTransaction() !== null;
  }

  function autosaveState(): DebugAutosave {
    if (deps.autosave === undefined) return { ...DEBUG_AUTOSAVE_NONE };
    const a = deps.autosave();
    // 자동화가 돌려받은 객체를 고쳐도 조립 코드의 값이 바뀌지 않게 필드만 옮긴다
    return { bannerVisible: a.bannerVisible, savedAt: a.savedAt };
  }

  function frameOrThrow(frame: number | undefined): number {
    const s = state();
    const f = frame ?? s.activeFrame;
    if (!isIndex(f, s.doc.frames.length)) {
      throw new Error(`프레임 인덱스 ${String(f)}는 0~${s.doc.frames.length - 1} 범위를 벗어납니다.`);
    }
    return f;
  }

  function summary(): DebugSummary {
    const s = state();
    const doc = s.doc;
    const bg = s.preview.background;
    const fx = s.effects;
    return {
      name: doc.name,
      width: doc.width,
      height: doc.height,
      layers: doc.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity })),
      frames: doc.frames.map((f) => ({ id: f.id, duration: f.duration })),
      activeLayerId: s.activeLayerId,
      activeLayerIndex: documentApi.layerIndex(doc, s.activeLayerId),
      activeFrame: s.activeFrame,
      tool: s.tool,
      // 자동화 쪽이 돌려받은 객체를 고쳐도 상태가 바뀌지 않게 사본을 준다
      toolOptions: { ...s.toolOptions },
      primary: colorApi.toHex(s.primary),
      secondary: colorApi.toHex(s.secondary),
      palette: doc.palette.map((c) => colorApi.toHex(c)),
      selection: s.selection === null ? null : { ...s.selection },
      view: { ...s.view },
      onion: { ...s.onion },
      effects: {
        outline: { placement: fx.outline.placement, neighbors: fx.outline.neighbors, color: colorApi.toHex(fx.outline.color) },
        replace: { from: colorApi.toHex(fx.replace.from), to: colorApi.toHex(fx.replace.to) },
        scope: fx.scope,
      },
      preview: {
        playing: s.preview.playing,
        frame: deps.previewFrame(),
        scale: s.preview.scale,
        background: bg.kind === 'checker' ? 'checker' : colorApi.toHex(bg.color),
      },
      undoDepth: deps.store.history.undoDepth(),
      redoDepth: deps.store.history.redoDepth(),
      dirty: s.dirty,
      revision: s.revision,
      notice: s.notice === null ? null : s.notice.text,
      noticeSeq: s.notice === null ? null : s.notice.seq,
      autosave: autosaveState(),
      hover: s.hover === null ? null : { x: s.hover.x, y: s.hover.y },
    };
  }

  function getPixel(x: number, y: number, at?: CelRef): HexColor | null {
    const s = state();
    if (!inDoc(s.doc, x, y)) return null;
    const r = resolveCel(s, at);
    if (typeof r === 'string') return null;
    return pixelHex(r.cel, x, y);
  }

  function getCompositePixel(x: number, y: number, frame?: number): HexColor | null {
    const s = state();
    if (!inDoc(s.doc, x, y)) return null;
    const f = frame ?? s.activeFrame;
    if (!isIndex(f, s.doc.frames.length)) return null;
    return pixelHex(compositeApi.compositeFrame(s.doc, f), x, y);
  }

  function celHash(at?: CelRef): string {
    return bufferApi.hash(celOrThrow(at).cel);
  }

  function celCopy(at?: CelRef): { readonly width: number; readonly height: number; readonly data: number[] } {
    const cel = celOrThrow(at).cel;
    // 일반 배열로 바꿔 브라우저 자동화가 JSON으로 그대로 받게 한다
    return { width: cel.width, height: cel.height, data: Array.from(cel.data) };
  }

  function alphaStats(at?: CelRef | 'composite'): AlphaStats {
    const out = { transparent: 0, opaque: 0, partial: 0 };
    if (at === 'composite') {
      const s = state();
      countAlpha(compositeApi.compositeFrame(s.doc, frameOrThrow(undefined)), out);
    } else {
      countAlpha(celOrThrow(at).cel, out);
    }
    return out;
  }

  function colorCounts(at?: CelRef | 'all'): Record<string, number> {
    const counts = new Map<number, number>();
    if (at === 'all') {
      const doc = state().doc;
      for (const layer of doc.layers) {
        for (const frame of doc.frames) countColors(documentApi.getCel(doc, layer.id, frame.id), counts);
      }
    } else {
      countColors(celOrThrow(at).cel, counts);
    }
    const out: Record<string, number> = {};
    for (const [key, n] of counts) out[colorApi.toHex(colorOfKey(key))] = n;
    return out;
  }

  function pixelToClient(x: number, y: number): { readonly x: number; readonly y: number } {
    const s = state();
    // 캔버스 입력과 같은 metrics·layout 식을 써야 자동화가 클릭한 위치가 이 화소로 되돌아온다
    const m = deps.renderer.metrics();
    const layout = viewportApi.layout(s.view, s.doc.width, s.doc.height, m);
    return viewportApi.pixelToClient(x, y, layout, m);
  }

  async function run(action: Action): Promise<ActionResult> {
    if (typeof action !== 'object' || action === null) return fail('액션은 type이 있는 객체여야 합니다.');
    const blocked = blockedMessage(action.type);
    if (blocked !== null) return fail(blocked);
    try {
      return await deps.dispatch(action);
    } catch (err) {
      return fail(errorText(err));
    }
  }

  function stroke(toolId: ToolId, points: readonly Point[], opts?: StrokeOptions): ActionResult {
    // 다른 검사보다 먼저 본다. 도구 down이 새 트랜잭션을 열면 사람의 획이 알림 없이 사라진다
    if (strokeActive()) return fail(HOOK_STROKE_ACTIVE_MESSAGE);
    // 자동화가 타입 밖 이름('toString' 등)을 넘겨도 프로토타입 속성을 도구로 읽지 않게 자기 속성만 본다
    const t = Object.prototype.hasOwnProperty.call(deps.tools, toolId) ? deps.tools[toolId] : undefined;
    if (t === undefined) return fail(`알 수 없는 도구입니다: ${String(toolId)}`);
    if (!Array.isArray(points) || points.length === 0) return fail('획의 점이 없습니다.');
    const bad = points.findIndex((p) => !isIntPoint(p));
    if (bad >= 0) return fail(`${bad}번 점의 좌표가 정수가 아닙니다.`);

    const button = opts?.button ?? 0;
    const shift = opts?.shift ?? false;
    const input = (p: Point): PointerInput => ({ x: p.x, y: p.y, button, shift, ctrl: false, alt: false });
    const ctx = deps.toolContext;
    const revision = state().revision;
    const first = points[0];
    const last = points[points.length - 1];
    try {
      t.down(ctx, input(first));
      // 도형·선택 도구는 move에서 끝점 도형을 칠하므로 마지막 점에도 move를 부른다. 점이 하나면 move 없이 끝낸다
      for (let i = 1; i < points.length; i++) t.move(ctx, input(points[i]));
      t.up(ctx, input(last));
    } catch (err) {
      // 획을 반쯤 칠한 채 두지 않는다. cancel까지 실패하면 처음 오류를 알린다
      try {
        t.cancel(ctx);
      } catch {
        // 처음 오류가 원인이므로 여기서는 버린다
      }
      return fail(`도구 ${toolId}에서 오류가 났습니다: ${errorText(err)}`);
    }
    if (state().revision === revision) {
      return { ok: true, message: '문서가 바뀌지 않았습니다(숨긴 레이어, 범위 밖 좌표, 같은 색, 문서를 바꾸지 않는 도구 등).' };
    }
    return { ok: true };
  }

  function exportPng(opts?: { readonly scale?: number; readonly frame?: number }): string {
    const doc = state().doc;
    const file = exportApi.png(doc, { scale: opts?.scale ?? 1, frameIndex: frameOrThrow(opts?.frame) });
    return base64Api.encode(file.bytes);
  }

  function exportSheet(opts?: Partial<SpriteSheetOptions>): { readonly png: string; readonly json: AsepriteSheetJson } {
    const full: SpriteSheetOptions = {
      scale: opts?.scale ?? SHEET_DEFAULTS.scale,
      layout: opts?.layout ?? SHEET_DEFAULTS.layout,
      padding: opts?.padding ?? SHEET_DEFAULTS.padding,
    };
    const sheet = exportApi.sheet(state().doc, full);
    return { png: base64Api.encode(sheet.png.bytes), json: sheet.data };
  }

  function savePalette(format: PaletteFormat): string {
    // 형식 문자열이 틀리면 format()이 gpl로 처리해 버리므로 먼저 막는다
    if (!PALETTE_FORMATS.includes(format)) throw new Error(`알 수 없는 팔레트 형식입니다: ${String(format)}`);
    const doc = state().doc;
    // 화면의 palette.export와 같은 줄기를 쓴다. 문서 이름의 '/'·':'가 Name: 줄에 그대로 들어가지 않게 한다(N4)
    return paletteFilesApi.format(doc.palette, format, fileNameApi.stem(doc.name));
  }

  function loadPalette(text: string, format: PaletteFormat): ActionResult {
    if (!PALETTE_FORMATS.includes(format)) return fail(`알 수 없는 팔레트 형식입니다: ${String(format)}`);
    if (typeof text !== 'string') return fail('팔레트 파일 텍스트가 문자열이 아닙니다.');
    const parsed = paletteFilesApi.parse(text, format);
    // 색이 없는 결과를 적용하면 팔레트가 비어 버리므로 적용하지 않는다
    if (parsed.error !== undefined) return fail(parsed.error);
    if (parsed.colors.length === 0) return fail('팔레트 파일에 색이 없습니다.');
    return syncResult(deps.dispatch({ type: 'palette.set', colors: parsed.colors }));
  }

  function saveProject(opts?: SaveProjectOptions): string {
    // 기본은 상태를 바꾸지 않는다(파일로 쓰지 않았을 수 있다). MCP가 파일에 실제로 쓴 뒤에만 markSaved: true로 부른다
    const text = projectApi.serialize(state().doc);
    if (opts?.markSaved === true) deps.store.markSaved();
    return text;
  }

  function loadProject(text: string, opts?: LoadProjectOptions): ActionResult {
    if (typeof text !== 'string') return fail('프로젝트 파일 텍스트가 문자열이 아닙니다.');
    const parsed = projectApi.parse(text);
    if (!parsed.ok) return fail(parsed.error);
    const r = syncResult(deps.dispatch({ type: 'document.replace', doc: parsed.doc }));
    // document.replace는 dirty를 false로 둔다. 파일에서 읽지 않은 문서(MCP 대상 옮기기)는 저장 안 됨으로 남겨야
    // 탭을 닫을 때 자동 저장·저장 안내가 그 작업을 놓치지 않는다
    if (r.ok && opts?.markDirty === true) deps.store.markDirty();
    return r;
  }

  function drawPixelMap(input: PixelMapDrawInput, at?: CelRef): PixelMapDrawResult {
    // 입력 검사보다 먼저 본다(계약). 칠하기가 beginTransaction을 부르면 사람의 획이 취소된다
    if (strokeActive()) return { ok: false, message: HOOK_STROKE_ACTIVE_MESSAGE, changed: 0 };
    return drawPixelMapImpl(deps.store, resolveCel, input, at);
  }

  function readPixelMap(opts?: PixelMapReadOptions): PixelMapReadResult {
    return readPixelMapImpl(state(), resolveCel, opts);
  }

  function previewImage(opts?: PreviewImageOptions): PreviewImage {
    return previewImageImpl(state(), resolveCel, opts);
  }

  return {
    version: PXE_HOOK_VERSION,
    summary,
    getPixel,
    getCompositePixel,
    celHash,
    celCopy,
    alphaStats,
    colorCounts,
    pixelToClient,
    run,
    stroke,
    exportPng,
    exportSheet,
    savePalette,
    loadPalette,
    saveProject,
    loadProject,
    drawPixelMap,
    readPixelMap,
    previewImage,
  };
}

function install(deps: DebugDeps, target: DebugTarget): PxeDebugApi {
  const api = createDebugApi(deps);
  target.__pxe = api;
  return api;
}

export const debugApi: DebugApi = { install };
