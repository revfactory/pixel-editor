// 파일 액션 처리(app-file-actions). 대화상자·파일 선택·내려받기·자동 저장 기록이 필요한 FileAction을 처리한다.
// 문서 변경은 직접 하지 않고 CoreAction(document.new·document.replace·palette.set)을 dispatchCore로 보낸다.
// (개정 6) deps.interactive가 false면 자동화(디버그 훅·MCP) 경로라 대화상자·파일 선택 창을 열지 않는다.
import type { ActionResult, CoreAction, FileAction, NoticeLevel, PaletteFormat, PixelDocument } from '../../../../../src/core/types';
import { exportApi } from '../../../../../src/io/export';
import { fileNameApi } from '../../../../../src/io/filename';
import { paletteFilesApi } from '../../../../../src/io/palette-files';
import { projectApi } from '../../../../../src/io/project';
import type { ExportedFile } from '../../../../../src/io/types';
import { autosaveApi } from './autosave';
import { FILE_ACTION_NEEDS_DIALOG_MESSAGE } from '../../../../../src/app/types';
import type { FileActionDeps, FileActionHandler, FileActionsApi } from '../../../../../src/app/types';

const OK: ActionResult = { ok: true };
const CANCELLED = '취소했습니다';
const NEW_DOCUMENT_CONFIRM = '저장하지 않은 변경이 있습니다. 새 문서를 만들까요?';
const OPEN_CONFIRM = '저장하지 않은 변경이 있습니다. 다른 프로젝트를 열까요?';
const PROJECT_ACCEPT = '.json,.pxe.json';
const PALETTE_ACCEPT = '.hex,.gpl';
const JSON_MIME = 'application/json';
const TEXT_MIME = 'text/plain';
const PALETTE_FORMATS: readonly PaletteFormat[] = ['hex', 'gpl'];
/** 사람이 고르거나 확인해야만 진행되는 액션. 자동화 경로에서는 응답할 사람이 없어 실행하지 않는다 */
const NEEDS_DIALOG: ReadonlySet<FileAction['type']> = new Set<FileAction['type']>([
  'file.new',
  'file.open',
  'file.exportPng',
  'file.exportSheet',
  'palette.import',
]);

function fail(message: string): ActionResult {
  return { ok: false, message };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** never 검사에 걸린 값을 문구로 바꾼다. 타입 밖 값(디버그 훅의 JSON 등)이 실제로 들어올 수 있다 */
function describeUnknown(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'type' in value) return String(value.type);
  return String(value);
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function create(deps: FileActionDeps): FileActionHandler {
  const { store, dispatchCore, dialogs, files, storage, hideBanner } = deps;
  // 생략하면 화면 경로(대화상자 사용)다. 기존 조립 코드·테스트가 값을 넘기지 않아도 동작이 바뀌지 않게 한다
  const interactive = deps.interactive !== false;

  function notice(level: NoticeLevel, text: string): void {
    dispatchCore({ type: 'notice.show', level, text });
  }

  /**
   * 오류 대화상자를 보인 뒤 ok=false로 끝낸다. 대화상자가 실패해도 원래 오류 문구를 돌려준다.
   * 자동화 경로에서는 대화상자를 닫을 사람이 없어 호출이 끝나지 않으므로(N8) 상태 표시줄 알림만 남긴다
   */
  async function failWithDialog(message: string): Promise<ActionResult> {
    if (!interactive) {
      try {
        notice('error', message);
      } catch {
        // 알림이 실패해도 호출한 쪽은 원래 오류 문구를 받아야 한다
      }
      return fail(message);
    }
    try {
      await dialogs.message(message, 'error');
    } catch {
      notice('error', message);
    }
    return fail(message);
  }

  /** 저장하지 않은 변경이 있을 때만 묻는다. 계속해도 되면 true */
  async function confirmDiscard(message: string, okLabel: string): Promise<boolean> {
    if (!store.getState().dirty) return true;
    return dialogs.confirm(message, okLabel);
  }

  /** 문서 교체 결과를 그대로 돌려주되, 실패하면 오류 대화상자를 보인다 */
  async function replaceDocument(doc: PixelDocument): Promise<ActionResult> {
    const action: CoreAction = { type: 'document.replace', doc };
    const result = dispatchCore(action);
    if (!result.ok) return failWithDialog(result.message ?? '문서를 바꾸지 못했습니다.');
    return OK;
  }

  async function newFile(): Promise<ActionResult> {
    if (!(await confirmDiscard(NEW_DOCUMENT_CONFIRM, '새 문서'))) return fail(CANCELLED);
    const doc = store.getState().doc;
    const options = await dialogs.newDocument({ width: doc.width, height: doc.height });
    if (options === null) return fail(CANCELLED);
    return dispatchCore({ type: 'document.new', options });
  }

  async function openFile(): Promise<ActionResult> {
    if (!(await confirmDiscard(OPEN_CONFIRM, '열기'))) return fail(CANCELLED);
    const picked = await files.pickText(PROJECT_ACCEPT);
    if (picked === null) return fail(CANCELLED);
    const parsed = projectApi.parse(picked.text);
    // 높은 버전·깨진 파일은 현재 문서를 그대로 두고 이유를 보인다
    if (!parsed.ok) return failWithDialog(parsed.error);
    const replaced = await replaceDocument(parsed.doc);
    if (!replaced.ok) return replaced;
    // 방금 연 파일과 내용이 같으므로 저장한 상태다
    store.markSaved();
    notice('info', `프로젝트를 열었습니다: ${picked.name}`);
    return OK;
  }

  function saveFile(): ActionResult {
    const doc = store.getState().doc;
    const file: ExportedFile = {
      filename: projectApi.filename(doc),
      mime: JSON_MIME,
      bytes: utf8(projectApi.serialize(doc)),
    };
    files.download(file);
    store.markSaved();
    notice('info', `프로젝트를 저장했습니다: ${file.filename}`);
    return OK;
  }

  async function exportPng(): Promise<ActionResult> {
    const state = store.getState();
    // 대화상자에서 고른 프레임 번호는 이 문서 기준이므로 대화상자에 넘긴 문서를 내보낸다
    const doc = state.doc;
    const opts = await dialogs.exportPng(doc, { scale: 1, frameIndex: state.activeFrame });
    if (opts === null) return fail(CANCELLED);
    const file = exportApi.png(doc, opts);
    files.download(file);
    notice('info', `PNG를 내보냈습니다: ${file.filename}`);
    return OK;
  }

  async function exportSheet(): Promise<ActionResult> {
    const doc = store.getState().doc;
    const opts = await dialogs.exportSheet(doc, { scale: 1, layout: { kind: 'horizontal' }, padding: 0 });
    if (opts === null) return fail(CANCELLED);
    const sheet = exportApi.sheet(doc, opts);
    // JSON의 meta.image가 PNG 이름을 가리키므로 PNG를 먼저 내려받는다
    files.download(sheet.png);
    files.download(sheet.json);
    notice('info', `스프라이트 시트를 내보냈습니다: ${sheet.png.filename}, ${sheet.json.filename}`);
    return OK;
  }

  async function importPalette(): Promise<ActionResult> {
    const picked = await files.pickText(PALETTE_ACCEPT);
    if (picked === null) return fail(CANCELLED);
    const format = paletteFilesApi.detectFormat(picked.name);
    if (format === null) {
      return failWithDialog(`팔레트 파일 형식을 알 수 없습니다(${picked.name}). 확장자가 .hex 또는 .gpl인 파일을 고르세요.`);
    }
    const parsed = paletteFilesApi.parse(picked.text, format);
    // 색이 없는 결과를 적용하면 팔레트가 비어 버리므로 적용하지 않는다
    if (parsed.error !== undefined) return failWithDialog(parsed.error);
    if (parsed.colors.length === 0) return failWithDialog('팔레트 파일에 색이 없습니다.');
    const result = dispatchCore({ type: 'palette.set', colors: parsed.colors });
    if (!result.ok) return failWithDialog(result.message ?? '팔레트를 바꾸지 못했습니다.');
    notice(
      'info',
      `팔레트 ${parsed.colors.length}색을 불러왔습니다(건너뛴 중복 ${parsed.skippedDuplicates}개, 잘못된 줄 ${parsed.invalidLines}개)`,
    );
    return OK;
  }

  function exportPalette(format: PaletteFormat): ActionResult {
    // 디버그 훅·자동화가 타입 밖 값을 넘길 수 있다
    if (!PALETTE_FORMATS.includes(format)) return fail(`알 수 없는 팔레트 형식입니다: ${String(format)}`);
    const doc = store.getState().doc;
    // 프로젝트·PNG 파일과 같은 줄기를 써야 브라우저가 '/'·':'를 바꿔 저장한 이름과 어긋나지 않는다
    const stem = fileNameApi.stem(doc.name);
    const file: ExportedFile = {
      filename: `${stem}.${format}`,
      mime: TEXT_MIME,
      bytes: utf8(paletteFilesApi.format(doc.palette, format, stem)),
    };
    files.download(file);
    notice('info', `팔레트를 내보냈습니다: ${file.filename}`);
    return OK;
  }

  async function restoreAutosave(): Promise<ActionResult> {
    const record = autosaveApi.read(storage);
    if (record === null) {
      // 복원할 기록이 없으면 배너를 남겨 둘 이유가 없다
      hideBanner();
      return failWithDialog('복원할 자동 저장 기록이 없습니다.');
    }
    const parsed = projectApi.parse(record.project);
    // 기록이 깨졌으면 배너를 남겨 [버리기]를 고를 수 있게 한다
    if (!parsed.ok) return failWithDialog(`자동 저장 기록을 열 수 없습니다: ${parsed.error}`);
    const replaced = await replaceDocument(parsed.doc);
    if (!replaced.ok) return replaced;
    // 복원한 문서는 아직 파일로 저장되지 않았다. replaceDocument가 dirty를 false로 두므로 저장 안 됨으로 표시해야
    // 메뉴 막대에 '*'가 보이고 새 문서·열기가 확인을 묻는다. 히스토리를 쓰지 않으므로 실행 취소 단계는 생기지 않는다
    store.markDirty();
    hideBanner();
    notice('info', '자동 저장한 작업을 복원했습니다');
    return OK;
  }

  function discardAutosave(): ActionResult {
    autosaveApi.clear(storage);
    hideBanner();
    return OK;
  }

  async function handle(action: FileAction): Promise<ActionResult> {
    // 문서·알림을 바꾸지 않고 끝낸다. 자동화 쪽은 결과 문구로 전용 훅 함수를 안내받는다
    if (!interactive && NEEDS_DIALOG.has(action.type)) { notice('error', FILE_ACTION_NEEDS_DIALOG_MESSAGE); return fail(FILE_ACTION_NEEDS_DIALOG_MESSAGE); }
    switch (action.type) {
      case 'file.new':
        return newFile();
      case 'file.open':
        return openFile();
      case 'file.save':
        return saveFile();
      case 'file.exportPng':
        return exportPng();
      case 'file.exportSheet':
        return exportSheet();
      case 'palette.import':
        return importPalette();
      case 'palette.export':
        return exportPalette(action.format);
      case 'autosave.restore':
        return restoreAutosave();
      case 'autosave.discard':
        return discardAutosave();
      default: {
        // FileAction에 type이 늘었는데 case를 빠뜨리면 여기서 타입 검사가 실패한다
        const unhandled: never = action;
        return fail(`알 수 없는 파일 액션입니다: ${describeUnknown(unhandled)}`);
      }
    }
  }

  return async (action) => {
    try {
      return await handle(action);
    } catch (err) {
      // 예외를 밖으로 던지지 않는다. 디스패처 호출부가 결과를 보지 않을 수 있어 상태 표시줄에도 알린다
      const message = errorMessage(err);
      try {
        notice('error', message);
      } catch {
        // 알림까지 실패해도 결과는 돌려준다
      }
      return fail(message);
    }
  };
}

export const fileActionsApi: FileActionsApi = { create };
