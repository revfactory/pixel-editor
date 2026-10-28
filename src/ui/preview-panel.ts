// 미리보기 패널: 현재 프레임 또는 재생 중인 프레임을 정수 배율로 보여 준다.
// 재생 위치는 패널 안에서만 바뀌고 activeFrame·셀은 바꾸지 않는다(아키텍처 4절 7번, D10).
// 모듈 최상위에서 document·window에 접근하지 않는다(Node 테스트가 순수 함수를 가져다 쓴다).
import { colorApi } from '../core/color';
import { compositeApi } from '../core/composite';
import { PREVIEW_SCALES } from '../core/types';
import type {
  DocChangeKind,
  EditorState,
  PixelBuffer,
  PreviewBackground,
  PreviewScale,
  PreviewSettings,
  RGBA,
  StoreChange,
} from '../core/types';
import { CANVAS_COLORS, CHECKER_CELL_PX } from '../render/types';
import { UI_CLASSES, UI_DATA_ATTRS, UI_ELEMENT_IDS } from './types';
import type { PanelContext, PreviewPanel, PreviewPanelFactory } from './types';
import './preview.css';

// ─────────────────────────────────────────────────────────────
// 순수 함수(Node 테스트 대상)
// ─────────────────────────────────────────────────────────────

function positiveDuration(d: number): number {
  return Number.isFinite(d) && d > 0 ? d : 0;
}

/**
 * 경과 시간(ms)에 보여 줄 프레임 인덱스. 경과 시간을 전체 길이로 나눈 나머지 위치가 속한 프레임이다.
 * 프레임이 없거나 전체 길이가 0이면 0. 음수 경과 시간도 같은 주기로 감아 계산한다.
 */
export function frameAt(durations: readonly number[], elapsedMs: number): number {
  let total = 0;
  let lastPositive = 0;
  for (let i = 0; i < durations.length; i++) {
    const d = positiveDuration(durations[i]);
    if (d > 0) lastPositive = i;
    total += d;
  }
  if (!(total > 0) || !Number.isFinite(elapsedMs)) return 0;
  const t = ((elapsedMs % total) + total) % total;
  let acc = 0;
  for (let i = 0; i < durations.length; i++) {
    acc += positiveDuration(durations[i]);
    if (t < acc) return i;
  }
  // 부동소수 오차로 끝을 넘으면 시간이 있는 마지막 프레임
  return lastPositive;
}

/** 미리보기 캔버스 크기(캔버스 화소) = 문서 크기 × 배율 */
export function previewCanvasSize(docWidth: number, docHeight: number, scale: PreviewScale): { readonly width: number; readonly height: number } {
  return { width: docWidth * scale, height: docHeight * scale };
}

/**
 * 미리보기 캔버스의 CSS 크기(px) = 캔버스 크기 × r ÷ dpr, r = max(1, round(dpr)). dpr이 유한한 양수가 아니면 1로 본다.
 * CSS 크기를 캔버스 크기와 같게 두면 dpr 1.25 화면에서 브라우저가 1.25배로 다시 확대해 화소 폭이 고르지 않다.
 * 이렇게 정하면 캔버스 화소 하나가 r개(정수) 장치 화소로 그려진다(계약 PreviewSettings.scale 주석, D35).
 */
export function previewCssSize(width: number, height: number, dpr: number): { readonly width: number; readonly height: number } {
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const r = Math.max(1, Math.round(d));
  return { width: (width * r) / d, height: (height * r) / d };
}

/** 지금 화면의 devicePixelRatio. Node 테스트처럼 값이 없으면 NaN(previewCssSize가 1로 본다) */
function readDevicePixelRatio(): number {
  const v: unknown = Reflect.get(globalThis, 'devicePixelRatio');
  return typeof v === 'number' ? v : Number.NaN;
}

/** 캔버스 화소 단위 정수 사각형 */
export interface PreviewRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * 체커보드에서 checkerB로 칠할 칸 목록. 나머지는 checkerA다.
 * 칸 (cx, cy)는 cx+cy가 홀수면 B로, 편집 캔버스 렌더러와 같은 무늬다(왼쪽 위 칸이 A). 가장자리 칸은 캔버스 안으로 자른다.
 */
export function checkerCellsB(width: number, height: number, cell: number): PreviewRect[] {
  const out: PreviewRect[] = [];
  if (!(cell >= 1) || width <= 0 || height <= 0) return out;
  for (let cy = 0; cy * cell < height; cy++) {
    for (let cx = 0; cx * cell < width; cx++) {
      if ((cx + cy) % 2 === 0) continue;
      const x = cx * cell;
      const y = cy * cell;
      out.push({ x, y, w: Math.min(cell, width - x), h: Math.min(cell, height - y) });
    }
  }
  return out;
}

/** hex 입력칸 문자열 → 단색 배경. 해석할 수 없으면 null */
export function previewBackgroundFromHex(text: string): PreviewBackground | null {
  const color = colorApi.parseHex(text);
  return color === null ? null : { kind: 'color', color };
}

export function sameBackground(a: PreviewBackground, b: PreviewBackground): boolean {
  if (a.kind === 'checker' || b.kind === 'checker') return a.kind === b.kind;
  return colorApi.equals(a.color, b.color);
}

/** 미리보기에 보이는 내용이 바뀌는 문서 변경. 팔레트·이름 변경은 화면에 영향이 없다 */
const REDRAW_DOC_KINDS: ReadonlySet<DocChangeKind> = new Set<DocChangeKind>(['pixels', 'layers', 'frames', 'replace']);

/**
 * 저장소 알림에 미리보기를 다시 그려야 하는지.
 * 처음(null), 미리보기 설정, 화소·레이어·프레임·문서 교체(live 알림 포함), 멈춘 상태의 activeFrame 변경이면 true.
 * 재생 중에는 activeFrame이 바뀌어도 재생 위치를 보여 주므로 다시 그리지 않는다.
 */
export function needsPreviewRedraw(change: StoreChange | null, playing: boolean): boolean {
  if (change === null) return true;
  if (change.keys.has('preview')) return true;
  if (change.keys.has('doc')) {
    // 문서가 바뀌었는데 내용을 알 수 없으면 다시 그린다
    if (change.doc === null) return true;
    if (change.doc.kinds.some((k) => REDRAW_DOC_KINDS.has(k))) return true;
  }
  return change.keys.has('activeFrame') && !playing;
}

/** 배경 견본: 참고 화풍 배경(#081818), 검정, 흰색 */
export const PREVIEW_BACKGROUND_SWATCHES: readonly { readonly color: RGBA; readonly label: string }[] = [
  { color: { r: 0x08, g: 0x18, b: 0x18, a: 255 }, label: '참고 배경' },
  { color: { r: 0, g: 0, b: 0, a: 255 }, label: '검정' },
  { color: { r: 255, g: 255, b: 255, a: 255 }, label: '흰색' },
];

/** 재생 반복에 쓰는 시계와 프레임 요청. 테스트가 가짜 시계를 넣을 수 있게 분리한다 */
export interface PreviewTimer {
  now(): number;
  request(callback: () => void): number;
  cancel(handle: number): void;
}

function browserTimer(): PreviewTimer {
  return {
    now: () => performance.now(),
    request: (callback) => requestAnimationFrame(() => callback()),
    cancel: (handle) => cancelAnimationFrame(handle),
  };
}

// ─────────────────────────────────────────────────────────────
// 패널
// ─────────────────────────────────────────────────────────────

function context2d(c: HTMLCanvasElement, what: string): CanvasRenderingContext2D {
  const g = c.getContext('2d');
  if (g === null) throw new Error(`${what}의 2D 컨텍스트를 만들 수 없습니다.`);
  return g;
}

function setPressed(el: HTMLElement, on: boolean): void {
  el.classList.toggle(UI_CLASSES.active, on);
  el.setAttribute('aria-pressed', on ? 'true' : 'false');
}

function setInvalid(el: HTMLElement, bad: boolean): void {
  el.classList.toggle(UI_CLASSES.invalid, bad);
  if (bad) el.setAttribute('aria-invalid', 'true');
  else el.removeAttribute('aria-invalid');
}

function clampIndex(i: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(Math.max(Number.isFinite(i) ? Math.floor(i) : 0, 0), count - 1);
}

/** 가짜 시계를 받는 미리보기 패널. 앱은 createPreviewPanel을 쓴다 */
export function createPreviewPanelWith(ctx: PanelContext, timer: PreviewTimer): PreviewPanel {
  const doc = document;
  let latest: EditorState = ctx.store.getState();
  let playing = false;
  let playStart = 0;
  let playFrame = 0;
  let loopHandle: number | null = null;
  let destroyed = false;

  const el = doc.createElement('section');
  el.classList.add(UI_CLASSES.panel, 'pxe-preview-panel');
  el.setAttribute('aria-label', '미리보기');

  const title = doc.createElement('div');
  title.className = UI_CLASSES.panelTitle;
  title.textContent = '미리보기';

  // 캔버스 영역
  const stage = doc.createElement('div');
  stage.className = 'pxe-preview-stage';
  const canvas = doc.createElement('canvas');
  canvas.id = UI_ELEMENT_IDS.previewCanvas;
  canvas.className = 'pxe-preview-canvas';
  canvas.style.imageRendering = 'pixelated';
  stage.appendChild(canvas);
  const g = context2d(canvas, '미리보기 캔버스');
  // 문서 크기 보조 캔버스. 합성 화소를 1:1로 올린 뒤 drawImage로 정수 배율 확대한다
  const aux = doc.createElement('canvas');
  const ag = context2d(aux, '미리보기 보조 캔버스');
  let image: ImageData | null = null;

  // 재생 줄: 재생·정지 버튼과 프레임 번호
  const playRow = doc.createElement('div');
  playRow.classList.add(UI_CLASSES.row, 'pxe-preview-controls');
  const playButton = doc.createElement('button');
  playButton.type = 'button';
  playButton.className = UI_CLASSES.button;
  playButton.setAttribute(UI_DATA_ATTRS.action, 'preview.togglePlay');
  playButton.title = '재생·정지 (Enter)';
  playButton.addEventListener('click', () => {
    ctx.dispatch({ type: 'preview.togglePlay' });
  });
  const frameLabel = doc.createElement('span');
  frameLabel.className = 'pxe-preview-frame';
  playRow.append(playButton, frameLabel);

  // 배율 줄
  const scaleRow = doc.createElement('div');
  scaleRow.classList.add(UI_CLASSES.row, 'pxe-preview-controls');
  const scaleLabel = doc.createElement('span');
  scaleLabel.className = 'pxe-preview-label';
  scaleLabel.textContent = '배율';
  scaleRow.appendChild(scaleLabel);
  const scaleButtons: { readonly scale: PreviewScale; readonly button: HTMLButtonElement }[] = [];
  for (const scale of PREVIEW_SCALES) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = UI_CLASSES.button;
    button.textContent = `${scale}x`;
    button.title = `미리보기 ${scale}배`;
    button.setAttribute(UI_DATA_ATTRS.action, 'preview.set');
    button.setAttribute('data-scale', String(scale));
    button.addEventListener('click', () => {
      ctx.dispatch({ type: 'preview.set', patch: { scale } });
    });
    scaleButtons.push({ scale, button });
    scaleRow.appendChild(button);
  }

  // 배경 줄: 체커보드, 색 견본 3개, hex 입력칸
  const bgRow = doc.createElement('div');
  bgRow.classList.add(UI_CLASSES.row, 'pxe-preview-controls');
  const bgLabel = doc.createElement('span');
  bgLabel.className = 'pxe-preview-label';
  bgLabel.textContent = '배경';
  bgRow.appendChild(bgLabel);

  const checkerButton = doc.createElement('button');
  checkerButton.type = 'button';
  checkerButton.classList.add(UI_CLASSES.swatch, UI_CLASSES.checker);
  checkerButton.title = '체커보드(투명 표시)';
  checkerButton.setAttribute('aria-label', '배경 체커보드');
  checkerButton.setAttribute(UI_DATA_ATTRS.action, 'preview.set');
  checkerButton.setAttribute('data-background', 'checker');
  checkerButton.addEventListener('click', () => {
    ctx.dispatch({ type: 'preview.set', patch: { background: { kind: 'checker' } } });
  });
  bgRow.appendChild(checkerButton);

  const swatchButtons: { readonly color: RGBA; readonly button: HTMLButtonElement }[] = [];
  for (const sw of PREVIEW_BACKGROUND_SWATCHES) {
    const hex = colorApi.toHex(sw.color);
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = UI_CLASSES.swatch;
    button.style.backgroundColor = hex;
    button.title = `${hex} (${sw.label})`;
    button.setAttribute('aria-label', `배경 ${hex} ${sw.label}`);
    button.setAttribute(UI_DATA_ATTRS.action, 'preview.set');
    button.setAttribute('data-background', hex);
    const color = sw.color;
    button.addEventListener('click', () => {
      ctx.dispatch({ type: 'preview.set', patch: { background: { kind: 'color', color } } });
    });
    swatchButtons.push({ color, button });
    bgRow.appendChild(button);
  }

  const hexInput = doc.createElement('input');
  hexInput.type = 'text';
  hexInput.name = 'preview-background';
  hexInput.classList.add(UI_CLASSES.input, 'pxe-preview-hex');
  hexInput.placeholder = '#081818';
  hexInput.title = '배경색 hex(#rgb, #rrggbb, #rrggbbaa). Enter로 적용';
  hexInput.setAttribute('aria-label', '배경색 hex');
  hexInput.autocomplete = 'off';
  hexInput.spellcheck = false;
  hexInput.addEventListener('input', () => {
    const text = hexInput.value.trim();
    setInvalid(hexInput, text !== '' && previewBackgroundFromHex(text) === null);
  });
  hexInput.addEventListener('change', () => {
    const background = previewBackgroundFromHex(hexInput.value);
    if (background === null) {
      setInvalid(hexInput, true);
      return;
    }
    setInvalid(hexInput, false);
    // 저장된 값과 같은 색이면 저장소가 알리지 않아 syncControls가 불리지 않는다. 표기를 여기서 맞춘다
    if (background.kind === 'color') hexInput.value = colorApi.toHex(background.color);
    ctx.dispatch({ type: 'preview.set', patch: { background } });
  });
  bgRow.appendChild(hexInput);

  el.append(title, stage, playRow, scaleRow, bgRow);

  function syncControls(p: PreviewSettings): void {
    playButton.textContent = p.playing ? '정지' : '재생';
    setPressed(playButton, p.playing);
    for (const s of scaleButtons) setPressed(s.button, s.scale === p.scale);
    setPressed(checkerButton, p.background.kind === 'checker');
    const bg = p.background;
    for (const s of swatchButtons) setPressed(s.button, bg.kind === 'color' && colorApi.equals(bg.color, s.color));
    hexInput.value = bg.kind === 'color' ? colorApi.toHex(bg.color) : '';
    setInvalid(hexInput, false);
  }

  function shownFrame(): number {
    const count = latest.doc.frames.length;
    return clampIndex(playing ? playFrame : latest.activeFrame, count);
  }

  function paintBackground(width: number, height: number, bg: PreviewBackground): void {
    g.clearRect(0, 0, width, height);
    if (bg.kind === 'color') {
      g.fillStyle = colorApi.toHex(bg.color);
      g.fillRect(0, 0, width, height);
      return;
    }
    // 체커보드 칸은 캔버스 화소 단위다(계약 CHECKER_CELL_PX)
    g.fillStyle = CANVAS_COLORS.checkerA;
    g.fillRect(0, 0, width, height);
    g.fillStyle = CANVAS_COLORS.checkerB;
    for (const r of checkerCellsB(width, height, CHECKER_CELL_PX)) g.fillRect(r.x, r.y, r.w, r.h);
  }

  /** 합성 결과를 보조 캔버스에 1:1로 올린다. 화소 값은 셀 버퍼에서 온 것이고 캔버스에서 되읽지 않는다 */
  function upload(buf: PixelBuffer): void {
    if (aux.width !== buf.width) aux.width = buf.width;
    if (aux.height !== buf.height) aux.height = buf.height;
    let img = image;
    if (img === null || img.width !== buf.width || img.height !== buf.height) {
      img = ag.createImageData(buf.width, buf.height);
      image = img;
    }
    img.data.set(buf.data);
    ag.putImageData(img, 0, 0);
  }

  /** 캔버스 CSS 크기를 지금 캔버스 크기와 devicePixelRatio로 다시 정한다. 화소 버퍼는 건드리지 않는다 */
  function applyCssSize(): void {
    const css = previewCssSize(canvas.width, canvas.height, readDevicePixelRatio());
    const w = `${css.width}px`;
    const h = `${css.height}px`;
    if (canvas.style.width !== w) canvas.style.width = w;
    if (canvas.style.height !== h) canvas.style.height = h;
  }

  // 브라우저 확대·축소와 화면 배율 변경은 resize로 알려진다. Node 테스트에는 addEventListener가 없다
  const onResize = (): void => {
    if (!destroyed) applyCssSize();
  };
  const resizeTarget = typeof globalThis.addEventListener === 'function' ? globalThis : null;
  resizeTarget?.addEventListener('resize', onResize);

  function draw(): void {
    const state = latest;
    const d = state.doc;
    const frame = shownFrame();
    const { width, height } = previewCanvasSize(d.width, d.height, state.preview.scale);
    // 같은 값이라도 크기를 대입하면 캔버스가 지워지므로 바뀔 때만 대입한다
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    // dpr은 그릴 때마다 다시 읽는다(창이 다른 배율의 화면으로 옮겨 가도 다음 그리기에서 맞춘다)
    applyCssSize();
    // 크기를 바꾸면 이 값이 기본값(true)으로 돌아가므로 그릴 때마다 다시 지정한다
    g.imageSmoothingEnabled = false;
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    paintBackground(width, height, state.preview.background);
    upload(compositeApi.compositeFrame(d, frame));
    g.imageSmoothingEnabled = false;
    g.drawImage(aux, 0, 0, width, height);
    frameLabel.textContent = `프레임 ${frame + 1}/${d.frames.length}`;
  }

  function durations(): number[] {
    return latest.doc.frames.map((f) => f.duration);
  }

  function schedule(): void {
    if (loopHandle !== null) return;
    loopHandle = timer.request(tick);
  }

  function tick(): void {
    loopHandle = null;
    if (destroyed || !playing) return;
    // 시계가 시작 시각보다 앞선 값을 주어도 마지막 프레임으로 감기지 않게 0 아래를 자른다
    const elapsed = Math.max(0, timer.now() - playStart);
    const next = frameAt(durations(), elapsed);
    if (next !== playFrame) {
      playFrame = next;
      draw();
    }
    schedule();
  }

  function startPlay(): void {
    playing = true;
    // 재생을 시작할 때 경과 시간을 0으로 둔다
    playStart = timer.now();
    playFrame = frameAt(durations(), 0);
    schedule();
  }

  function stopPlay(): void {
    playing = false;
    if (loopHandle !== null) {
      timer.cancel(loopHandle);
      loopHandle = null;
    }
  }

  const panel: PreviewPanel = {
    el,
    update(state: EditorState, change: StoreChange | null): void {
      if (destroyed) return;
      latest = state;
      if (state.preview.playing && !playing) startPlay();
      else if (!state.preview.playing && playing) stopPlay();
      if (change === null || change.keys.has('preview')) syncControls(state.preview);
      if (needsPreviewRedraw(change, playing)) draw();
    },
    currentFrame(): number {
      return shownFrame();
    },
    destroy(): void {
      if (destroyed) return;
      stopPlay();
      destroyed = true;
      resizeTarget?.removeEventListener('resize', onResize);
      el.remove();
    },
  };
  return panel;
}

export const createPreviewPanel: PreviewPanelFactory = (ctx) => createPreviewPanelWith(ctx, browserTimer());
