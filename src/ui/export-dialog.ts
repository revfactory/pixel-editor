// PNG·스프라이트 시트 내보내기 대화상자 본문(ui-dialogs).
// 결과 크기는 실제 내보내기와 같은 exportApi.sheetLayout으로 계산해, 화면에 보인 크기와 내려받은 PNG 크기가 어긋나지 않게 한다.
import type { Layer, PixelDocument } from '../core/types';
import { exportApi } from '../io/export';
import { fileNameApi } from '../io/filename';
import { EXPORT_SCALES } from '../io/types';
import type { PngExportOptions, SpriteSheetOptions } from '../io/types';
import type { DialogBody, DialogKit } from './dialog';
import { UI_CLASSES } from './types';

// ─────────────────────────────────────────────────────────────
// 순수 함수
// ─────────────────────────────────────────────────────────────

export const TRANSLUCENT_LAYER_WARNING = '레이어 불투명도가 100% 미만이라 반투명 화소가 생깁니다';

/**
 * 내보낸 그림에 반투명 화소를 만드는 레이어: 보이고 불투명도가 0보다 크고 1보다 작은 레이어.
 * 불투명도 0인 레이어는 합성에서 빠지므로(compositeApi) 반투명 화소를 만들지 않는다
 */
export function translucentLayers(doc: PixelDocument): Layer[] {
  return doc.layers.filter((l) => l.visible && l.opacity > 0 && l.opacity < 1);
}

/** 경고가 필요하면 경고 문장, 아니면 null */
export function translucencyWarning(doc: PixelDocument): string | null {
  return translucentLayers(doc).length > 0 ? TRANSLUCENT_LAYER_WARNING : null;
}

/** 게임 엔진 가져오기 설정(pixel-art-domain export-formats.md 7절). 빠뜨리면 엔진에서 스프라이트가 흐리게 보인다 */
export interface EngineImportRow {
  readonly engine: string;
  readonly settings: string;
}

export const ENGINE_IMPORT_SETTINGS: readonly EngineImportRow[] = [
  {
    engine: 'Unity',
    settings:
      'Texture Type: Sprite (2D and UI), Filter Mode: Point (no filter), Compression: None, ' +
      'Pixels Per Unit: 게임 타일 크기(예: 32), Sprite Mode: Multiple 후 Sprite Editor에서 Grid By Cell Size로 자르기',
  },
  {
    engine: 'Godot 4',
    settings:
      '프로젝트 설정 Rendering → Textures → Default Texture Filter를 Nearest로 지정. ' +
      'Sprite2D의 hframes·vframes 또는 AnimatedSprite2D의 SpriteFrames에서 시트를 자른다',
  },
  {
    // MVP 문서에는 태그가 없어 시트 JSON frameTags가 []이므로 태그로 애니메이션을 만드는 함수는 아무것도 만들지 않는다.
    // 그래서 프레임 이름({줄기} 0.png ~ {줄기} {n-1}.png)으로 애니메이션을 만드는 방법을 안내한다(아키텍처 D36)
    engine: 'Phaser 3',
    settings:
      '게임 설정에 pixelArt: true. this.load.aseprite(key, png, json)로 읽은 뒤 ' +
      "this.anims.create({ key: 동작 이름, frames: this.anims.generateFrameNames(key, { prefix: '{줄기} ', " +
      "suffix: '.png', start: 0, end: 프레임 수 - 1 }) })로 애니메이션을 만든다. " +
      '{줄기}는 시트 JSON 프레임 이름에서 번호 앞부분이다',
  },
  {
    engine: 'PixiJS 8',
    settings: "TextureStyle.defaultOptions.scaleMode = 'nearest', 시트 JSON은 Assets.load로 읽는다",
  },
];

/**
 * 시트 JSON의 index번 프레임 이름. exportApi.sheet의 frames[].filename과 같은 형식 `{줄기} {i}.png`이고
 * 줄기도 같은 fileNameApi.stem(doc.name)을 쓴다. 배율·배치와 관계없다
 */
export function sheetFrameName(doc: PixelDocument, index: number): string {
  return `${fileNameApi.stem(doc.name)} ${index}.png`;
}

export interface SheetFrameNameRange {
  readonly first: string;
  readonly last: string;
}

/** 첫 프레임과 마지막 프레임의 시트 JSON 이름. 프레임이 하나면 둘이 같다 */
export function sheetFrameNameRange(doc: PixelDocument): SheetFrameNameRange {
  return { first: sheetFrameName(doc, 0), last: sheetFrameName(doc, Math.max(doc.frames.length - 1, 0)) };
}

/**
 * 시트 대화상자의 프레임 이름 안내 한 줄. 예: '프레임 이름: hero_run 0.png ~ hero_run 5.png', 프레임이 하나면 '프레임 이름: hero 0.png'.
 * 엔진에서 프레임 이름으로 애니메이션을 만들 때(Phaser generateFrameNames의 prefix·end) 이 줄을 보고 값을 넣는다
 */
export function sheetFrameNamesText(doc: PixelDocument): string {
  const { first, last } = sheetFrameNameRange(doc);
  return doc.frames.length > 1 ? `프레임 이름: ${first} ~ ${last}` : `프레임 이름: ${first}`;
}

/** 'W × H' 형식 크기 문구 */
function sizeText(width: number, height: number): string {
  return `${width} × ${height}`;
}

/** PNG 한 장의 결과 크기(원본 × 배율) */
export function pngSizeText(doc: PixelDocument, scale: number): string {
  return sizeText(doc.width * scale, doc.height * scale);
}

/** 시트 결과 크기. 예: 32×32·6프레임, 가로 한 줄, 배율 2, 간격 0 → '384 × 64'. 옵션이 잘못되면 RangeError(exportApi) */
export function sheetSizeText(doc: PixelDocument, opts: SpriteSheetOptions): string {
  const layout = exportApi.sheetLayout(doc.frames.length, doc.width, doc.height, opts);
  return sizeText(layout.width, layout.height);
}

function isScale(value: number): boolean {
  return Number.isInteger(value) && value >= 1;
}

/** 배율 선택지: EXPORT_SCALES에 initial 배율(예: 3)이 없으면 넣어 처음 값이 그대로 보이게 한다 */
export function scaleChoices(initialScale: number): number[] {
  const list = [...EXPORT_SCALES];
  if (isScale(initialScale) && !list.includes(initialScale)) list.push(initialScale);
  return list.sort((a, b) => a - b);
}

/** 빈칸은 NaN으로 읽는다(Number('')은 0이라 빈칸이 간격 0으로 통과하는 것을 막는다) */
function parseNumberText(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? Number.NaN : Number(trimmed);
}

// PNG 내보내기

export interface PngExportForm {
  readonly scale: number;
  readonly frameIndex: number;
}

/** 처음 값. 프레임은 initial.frameIndex를 문서 범위로 자르고, 배율이 잘못됐으면 1 */
export function initialPngForm(doc: PixelDocument, initial: PngExportOptions): PngExportForm {
  const last = doc.frames.length - 1;
  const index = Number.isFinite(initial.frameIndex) ? Math.floor(initial.frameIndex) : 0;
  return {
    scale: isScale(initial.scale) ? initial.scale : 1,
    frameIndex: Math.min(Math.max(index, 0), last),
  };
}

export function pngExportResult(doc: PixelDocument, form: PngExportForm): PngExportOptions | null {
  if (!isScale(form.scale)) return null;
  if (!Number.isInteger(form.frameIndex) || form.frameIndex < 0 || form.frameIndex >= doc.frames.length) return null;
  return { scale: form.scale, frameIndex: form.frameIndex };
}

// 스프라이트 시트 내보내기

/** 간격 상한. 큰 값을 잘못 넣으면 PNG 버퍼가 커져 탭이 멈추므로 막는다 */
export const SHEET_PADDING_MAX = 256;

export interface SheetExportForm {
  readonly layout: 'horizontal' | 'grid';
  /** 격자 열 수 입력칸 글자. 가로 한 줄이면 쓰지 않는다 */
  readonly columns: string;
  readonly scale: number;
  /** 간격 입력칸 글자 */
  readonly padding: string;
}

/** 격자 열 수 기본값: 정사각형에 가까운 시트가 되는 열 수 */
function defaultColumns(frameCount: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(frameCount)));
}

export function initialSheetForm(doc: PixelDocument, initial: SpriteSheetOptions): SheetExportForm {
  const columns = initial.layout.kind === 'grid' ? initial.layout.columns : defaultColumns(doc.frames.length);
  return {
    layout: initial.layout.kind,
    columns: String(columns),
    scale: isScale(initial.scale) ? initial.scale : 1,
    padding: String(Number.isInteger(initial.padding) && initial.padding >= 0 ? initial.padding : 0),
  };
}

/** 격자 열 수 오류. 가로 한 줄이면 열 수를 쓰지 않으므로 null */
export function sheetColumnsError(form: SheetExportForm): string | null {
  if (form.layout !== 'grid') return null;
  const columns = parseNumberText(form.columns);
  if (!Number.isFinite(columns)) return '열 수에 숫자를 입력하세요.';
  if (!Number.isInteger(columns) || columns < 1) return '열 수는 1 이상의 정수여야 합니다.';
  return null;
}

export function sheetPaddingError(form: SheetExportForm): string | null {
  const padding = parseNumberText(form.padding);
  if (!Number.isFinite(padding)) return '간격에 숫자를 입력하세요.';
  if (!Number.isInteger(padding) || padding < 0 || padding > SHEET_PADDING_MAX) {
    return `간격은 0~${SHEET_PADDING_MAX} 사이 정수여야 합니다.`;
  }
  return null;
}

/** 입력 오류 문장(열 수 → 간격 → 배율 순서로 첫 오류). 없으면 null */
export function sheetFormError(form: SheetExportForm): string | null {
  return (
    sheetColumnsError(form) ?? sheetPaddingError(form) ?? (isScale(form.scale) ? null : '배율은 1 이상의 정수여야 합니다.')
  );
}

export function sheetExportResult(form: SheetExportForm): SpriteSheetOptions | null {
  if (sheetFormError(form) !== null) return null;
  return {
    scale: form.scale,
    layout: form.layout === 'grid' ? { kind: 'grid', columns: parseNumberText(form.columns) } : { kind: 'horizontal' },
    padding: parseNumberText(form.padding),
  };
}

// ─────────────────────────────────────────────────────────────
// DOM 본문
// ─────────────────────────────────────────────────────────────

function markInvalid(input: HTMLInputElement, invalid: boolean): void {
  input.classList.toggle(UI_CLASSES.invalid, invalid);
  if (invalid) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
}

function scaleSelect(kit: DialogKit, scale: number): HTMLSelectElement {
  const s = kit.select(
    scaleChoices(scale).map((n) => ({ value: String(n), label: `${n}배` })),
    String(scale),
  );
  s.dataset.field = 'scale';
  return s;
}

/** 반투명 경고 상자. 경고가 없으면 null */
function translucencyBox(kit: DialogKit, doc: PixelDocument): HTMLElement | null {
  const text = translucencyWarning(doc);
  if (text === null) return null;
  const box = kit.el('div', UI_CLASSES.warning);
  box.setAttribute('role', 'note');
  box.dataset.field = 'translucency-warning';
  box.append(kit.el('p', 'pxe-dialog-message', text));
  const names = translucentLayers(doc)
    .map((l) => `${l.name} ${Math.round(l.opacity * 100)}%`)
    .join(', ');
  box.append(kit.el('p', 'pxe-dialog-note', `해당 레이어: ${names}`));
  return box;
}

/** 접을 수 있는 '게임 엔진 가져오기 설정' 표 */
function engineSettings(kit: DialogKit, open: boolean): HTMLDetailsElement {
  const details = kit.el('details', 'pxe-dialog-engines');
  details.open = open;
  details.dataset.field = 'engine-settings';
  details.append(kit.el('summary', undefined, '게임 엔진 가져오기 설정'));
  const table = kit.el('table');
  const head = kit.el('tr');
  const engineHead = kit.el('th', undefined, '엔진');
  engineHead.scope = 'col';
  const settingsHead = kit.el('th', undefined, '설정');
  settingsHead.scope = 'col';
  head.append(engineHead, settingsHead);
  const thead = kit.el('thead');
  thead.append(head);
  const tbody = kit.el('tbody');
  for (const row of ENGINE_IMPORT_SETTINGS) {
    const tr = kit.el('tr');
    const th = kit.el('th', undefined, row.engine);
    th.scope = 'row';
    tr.append(th, kit.el('td', undefined, row.settings));
    tbody.append(tr);
  }
  table.append(thead, tbody);
  details.append(table);
  // 배율을 키워 내보내면 엔진의 화소 단위도 같은 배율로 맞춰야 게임 화면 크기가 원본 기준과 같아진다
  details.append(kit.el('p', 'pxe-dialog-note', '2배 이상으로 내보냈다면 Pixels Per Unit 같은 화소 단위 설정에도 같은 배율을 곱합니다.'));
  return details;
}

/** '결과 크기' 줄. value(data-field="size")에는 'W × H'만 넣어 자동화가 문구 그대로 비교할 수 있게 하고, 단위·설명은 note에 둔다 */
function resultLine(kit: DialogKit): { row: HTMLElement; value: HTMLElement; note: HTMLElement } {
  const row = kit.el('p', 'pxe-dialog-result');
  const value = kit.el('span', 'pxe-dialog-size');
  value.dataset.field = 'size';
  const note = kit.el('span', 'pxe-dialog-suffix');
  row.append(kit.el('span', 'pxe-dialog-label', '결과 크기'), value, note);
  return { row, value, note };
}

export function buildPngExportBody(
  kit: DialogKit,
  changed: () => void,
  doc: PixelDocument,
  initial: PngExportOptions,
): DialogBody<PngExportOptions> {
  let form = initialPngForm(doc, initial);
  const el = kit.el('div');

  const warning = translucencyBox(kit, doc);
  if (warning !== null) el.append(warning);

  const scale = scaleSelect(kit, form.scale);
  const frame = kit.select(
    doc.frames.map((f, i) => ({ value: String(i), label: `${i + 1} (${f.duration}ms)` })),
    String(form.frameIndex),
  );
  frame.dataset.field = 'frame';
  // 프레임이 하나뿐이면 고를 것이 없다
  frame.disabled = doc.frames.length < 2;
  const result = resultLine(kit);

  function sync(): void {
    result.value.textContent = pngSizeText(doc, form.scale);
    result.note.textContent = '화소';
    changed();
  }
  scale.addEventListener('change', () => {
    form = { ...form, scale: Number(scale.value) };
    sync();
  });
  frame.addEventListener('change', () => {
    form = { ...form, frameIndex: Number(frame.value) };
    sync();
  });

  el.append(kit.field('배율', scale), kit.field('프레임', frame), result.row, engineSettings(kit, false));
  sync();
  return { el, result: () => pngExportResult(doc, form) };
}

export function buildSheetExportBody(
  kit: DialogKit,
  changed: () => void,
  doc: PixelDocument,
  initial: SpriteSheetOptions,
): DialogBody<SpriteSheetOptions> {
  let form = initialSheetForm(doc, initial);
  const el = kit.el('div');

  const warning = translucencyBox(kit, doc);
  if (warning !== null) el.append(warning);

  const layout = kit.select(
    [
      { value: 'horizontal', label: '가로 한 줄' },
      { value: 'grid', label: '격자' },
    ],
    form.layout,
  );
  layout.dataset.field = 'layout';
  const columns = kit.numberInput(form.columns, 1, null);
  columns.dataset.field = 'columns';
  const scale = scaleSelect(kit, form.scale);
  const padding = kit.numberInput(form.padding, 0, SHEET_PADDING_MAX);
  padding.dataset.field = 'padding';
  const error = kit.el('p', 'pxe-dialog-error');
  error.setAttribute('role', 'alert');
  error.dataset.field = 'error';
  const result = resultLine(kit);
  // 프레임 이름은 문서 이름과 프레임 수로만 정해지고 입력값과 관계없어 한 번만 만든다
  const frameNames = kit.el('p', 'pxe-dialog-note', sheetFrameNamesText(doc));
  frameNames.dataset.field = 'frame-names';

  function sync(): void {
    columns.disabled = form.layout !== 'grid';
    const message = sheetFormError(form);
    const options = sheetExportResult(form);
    markInvalid(columns, sheetColumnsError(form) !== null);
    markInvalid(padding, sheetPaddingError(form) !== null);
    error.textContent = message ?? '';
    error.hidden = message === null;
    result.value.textContent = options === null ? '—' : sheetSizeText(doc, options);
    result.note.textContent = options === null ? '' : `화소 · 프레임 ${doc.frames.length}개`;
    changed();
  }
  layout.addEventListener('change', () => {
    form = { ...form, layout: layout.value === 'grid' ? 'grid' : 'horizontal' };
    sync();
  });
  columns.addEventListener('input', () => {
    form = { ...form, columns: columns.value };
    sync();
  });
  scale.addEventListener('change', () => {
    form = { ...form, scale: Number(scale.value) };
    sync();
  });
  padding.addEventListener('input', () => {
    form = { ...form, padding: padding.value };
    sync();
  });

  el.append(
    kit.field('배치', layout),
    kit.field('열 수', columns),
    kit.field('배율', scale),
    kit.field('간격', padding, '화소'),
    error,
    result.row,
    // 시트는 엔진으로 옮기는 용도라 설정 표를 펼친 채로 보여 준다
    engineSettings(kit, true),
    // 표를 접어도 보이도록 표 밖, 표 바로 아래에 둔다
    frameNames,
  );
  sync();
  return { el, result: () => sheetExportResult(form) };
}
