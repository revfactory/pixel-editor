// ui-dialogs·fix-dialogs-enter-phaser 테스트. Vitest 환경은 node라 DOM이 없다.
// 화면 동작 기준("(브라우저)")은 DOM 없이 검사할 수 있는 부분(진행 상태, 키 판정, 입력 검사, 결과 계산)을 검사한다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { documentApi } from '../core/document';
import type { PixelDocument } from '../core/types';
import { exportApi } from '../io/export';
import type { SpriteSheetOptions } from '../io/types';
import { pngApi } from '../io/png';
import { createDialogStack, dialogKeyCommand, dialogsApi } from './dialog';
import {
  ENGINE_IMPORT_SETTINGS,
  TRANSLUCENT_LAYER_WARNING,
  initialPngForm,
  initialSheetForm,
  pngExportResult,
  pngSizeText,
  scaleChoices,
  sheetExportResult,
  sheetFormError,
  sheetFrameName,
  sheetFrameNameRange,
  sheetFrameNamesText,
  sheetSizeText,
  translucencyWarning,
  translucentLayers,
} from './export-dialog';
import type { SheetExportForm } from './export-dialog';
import {
  activePreset,
  applySizePreset,
  initialNewDocumentForm,
  newDocumentFormError,
  newDocumentResult,
  validateDocSize,
} from './new-document-dialog';
import { UI_THEME_VARS } from './types';

/** w×h 문서에 프레임을 frames개까지 늘린다(모든 레이어에 투명 셀을 넣어 validate가 []가 되게). name을 주면 문서 이름으로 쓴다 */
function docWithFrames(width: number, height: number, frames: number, name?: string): PixelDocument {
  const doc = documentApi.create(name === undefined ? { width, height } : { width, height, name });
  for (let i = 2; i <= frames; i++) {
    const id = `f${i}`;
    doc.frames.push({ id, duration: 100 });
    for (const layer of doc.layers) {
      layer.cels.set(id, { width, height, data: new Uint8ClampedArray(width * height * 4) });
    }
  }
  return doc;
}

/** 맨 위에 레이어를 하나 더 얹은 문서 */
function docWithTopLayer(opacity: number, visible: boolean): PixelDocument {
  const doc = documentApi.create({ width: 8, height: 8 });
  const top = documentApi.makeLayer(doc, '그림자');
  top.opacity = opacity;
  top.visible = visible;
  doc.layers.push(top);
  expect(documentApi.validate(doc)).toEqual([]);
  return doc;
}

function readSource(name: string): string {
  return readFileSync(new URL(name, import.meta.url), 'utf8');
}

/** 블록 주석과 줄 주석을 지운다(문자열 안의 '://'은 남긴다) */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
}

describe('validateDocSize', () => {
  it('validateDocSize(32,40)은 null이고, (0,10)·(513,10)·(10.5,10)·(NaN,10)은 오류 문자열이다', () => {
    expect(validateDocSize(32, 40)).toBeNull();
    for (const [w, h] of [
      [0, 10],
      [513, 10],
      [10.5, 10],
      [Number.NaN, 10],
    ]) {
      const error = validateDocSize(w, h);
      expect(typeof error).toBe('string');
      expect(error).not.toBe('');
    }
  });

  it('경계값: 1×1과 512×512는 통과하고, 높이 쪽 오류(10,0)·(10,513)·무한대도 오류 문자열이다', () => {
    expect(validateDocSize(1, 1)).toBeNull();
    expect(validateDocSize(512, 512)).toBeNull();
    expect(validateDocSize(10, 0)).toMatch(/높이/);
    expect(validateDocSize(10, 513)).toMatch(/높이/);
    expect(validateDocSize(Number.POSITIVE_INFINITY, 10)).toMatch(/너비/);
  });

  it('오류 문장은 한국어이고 어느 값이 잘못됐는지 적는다', () => {
    expect(validateDocSize(0, 10)).toBe('너비는 1~512 사이여야 합니다.');
    expect(validateDocSize(10.5, 10)).toBe('너비는 정수여야 합니다.');
    expect(validateDocSize(Number.NaN, 10)).toBe('너비에 숫자를 입력하세요.');
  });
});

describe('sheetSizeText', () => {
  it("sheetSizeText(32×32·6프레임 문서, horizontal, scale 2, padding 0)는 '384 × 64'다", () => {
    const doc = docWithFrames(32, 32, 6);
    expect(documentApi.validate(doc)).toEqual([]);
    expect(sheetSizeText(doc, { layout: { kind: 'horizontal' }, scale: 2, padding: 0 })).toBe('384 × 64');
  });

  it('격자 4열·간격 1·배율 1은 131 × 65, 프레임 1개 문서는 32 × 32다', () => {
    expect(sheetSizeText(docWithFrames(32, 32, 6), { layout: { kind: 'grid', columns: 4 }, scale: 1, padding: 1 })).toBe(
      '131 × 65',
    );
    expect(sheetSizeText(docWithFrames(32, 32, 1), { layout: { kind: 'horizontal' }, scale: 1, padding: 3 })).toBe(
      '32 × 32',
    );
  });

  it('대화상자에 보인 크기와 실제 내보낸 시트 PNG 크기가 같다(384 × 64)', () => {
    const doc = docWithFrames(32, 32, 6);
    const opts: SpriteSheetOptions = { layout: { kind: 'horizontal' }, scale: 2, padding: 0 };
    const png = pngApi.decode(exportApi.sheet(doc, opts).png.bytes);
    expect(sheetSizeText(doc, opts)).toBe('384 × 64');
    expect([png.width, png.height]).toEqual([384, 64]);
  });

  it('PNG 한 장 결과 크기: 32×32 문서 배율 4는 128 × 128, 1×1 문서 배율 1은 1 × 1이다', () => {
    expect(pngSizeText(docWithFrames(32, 32, 1), 4)).toBe('128 × 128');
    expect(pngSizeText(docWithFrames(1, 1, 1), 1)).toBe('1 × 1');
  });
});

describe('(브라우저) confirm·대화상자 진행 상태', () => {
  it('(브라우저) confirm은 확인 버튼에 true, 취소 버튼과 Esc에 false로 끝나고 대화상자 요소가 제거된다. 열려 있는 동안 isOpen()은 true, 닫힌 뒤 false다 — 확인', async () => {
    const stack = createDialogStack();
    let removed = 0;
    expect(stack.isOpen()).toBe(false);
    const session = stack.open<true>(() => true, () => (removed += 1));
    expect(stack.isOpen()).toBe(true);
    expect(session.isOpen()).toBe(true);
    expect(removed).toBe(0);

    expect(session.accept()).toBe(true);
    await expect(session.done).resolves.toBe(true);
    expect(removed).toBe(1);
    expect(stack.isOpen()).toBe(false);
    expect(session.isOpen()).toBe(false);
  });

  it('(브라우저) confirm은 확인 버튼에 true, 취소 버튼과 Esc에 false로 끝나고 대화상자 요소가 제거된다. 열려 있는 동안 isOpen()은 true, 닫힌 뒤 false다 — 취소 버튼', async () => {
    const stack = createDialogStack();
    let removed = 0;
    const session = stack.open<true>(() => true, () => (removed += 1));
    expect(stack.isOpen()).toBe(true);
    session.dismiss();
    // dialog.ts의 confirm은 null을 false로 바꾼다(value === true)
    await expect(session.done).resolves.toBeNull();
    expect(removed).toBe(1);
    expect(stack.isOpen()).toBe(false);
  });

  it('(브라우저) confirm은 확인 버튼에 true, 취소 버튼과 Esc에 false로 끝나고 대화상자 요소가 제거된다. 열려 있는 동안 isOpen()은 true, 닫힌 뒤 false다 — Esc', async () => {
    const stack = createDialogStack();
    let removed = 0;
    const session = stack.open<true>(() => true, () => (removed += 1));
    expect(session.handleKey({ key: 'Escape' }, { tagName: 'BUTTON' })).toBe(true);
    await expect(session.done).resolves.toBeNull();
    expect(removed).toBe(1);
    expect(stack.isOpen()).toBe(false);
  });

  it('닫힐 때 요소 제거(close)가 먼저 일어나고 그 뒤 done이 끝난다. close 시점에 isOpen()은 이미 false다', async () => {
    const stack = createDialogStack();
    const order: string[] = [];
    const session = stack.open<true>(
      () => true,
      () => order.push(`close:${String(stack.isOpen())}`),
    );
    const finished = session.done.then(() => order.push('done'));
    session.accept();
    await finished;
    expect(order).toEqual(['close:false', 'done']);
  });

  it('확인과 취소가 겹쳐도 한 번만 닫힌다(요소 제거 1회, 결과는 먼저 누른 쪽)', async () => {
    const stack = createDialogStack();
    let removed = 0;
    const session = stack.open<true>(() => true, () => (removed += 1));
    expect(session.accept()).toBe(true);
    session.dismiss();
    expect(session.accept()).toBe(false);
    expect(session.handleKey({ key: 'Escape' }, null)).toBe(false);
    await expect(session.done).resolves.toBe(true);
    expect(removed).toBe(1);
  });

  it('입력이 잘못돼 결과가 null이면 Enter·확인을 눌러도 닫히지 않는다(Enter는 처리한 키로 본다)', () => {
    const stack = createDialogStack();
    let removed = 0;
    const session = stack.open<{ w: number }>(() => null, () => (removed += 1));
    expect(session.handleKey({ key: 'Enter' }, { tagName: 'INPUT', type: 'number' })).toBe(true);
    expect(session.accept()).toBe(false);
    expect(removed).toBe(0);
    expect(stack.isOpen()).toBe(true);
    session.dismiss();
    expect(stack.isOpen()).toBe(false);
  });

  it('대화상자 위에 대화상자를 열면 키는 나중 것만 받고, 그것을 닫아도 앞의 것이 열려 있어 isOpen()은 true다', async () => {
    const stack = createDialogStack();
    const first = stack.open<true>(() => true, () => {});
    const second = stack.open<true>(() => true, () => {});
    expect(stack.top()).toBe(second);
    stack.top()?.handleKey({ key: 'Escape' }, null);
    await expect(second.done).resolves.toBeNull();
    expect(first.isOpen()).toBe(true);
    expect(stack.isOpen()).toBe(true);
    expect(stack.top()).toBe(first);
    first.accept();
    expect(stack.isOpen()).toBe(false);
    expect(stack.top()).toBeNull();
  });
});

describe('dialogKeyCommand(Esc 취소·Enter 확인)', () => {
  it('Esc는 어디서 눌러도 취소, 입력칸이나 초점 없음에서 Enter는 확인이다', () => {
    expect(dialogKeyCommand({ key: 'Escape' }, { tagName: 'INPUT' })).toBe('dismiss');
    expect(dialogKeyCommand({ key: 'Escape' }, null)).toBe('dismiss');
    expect(dialogKeyCommand({ key: 'Enter' }, { tagName: 'INPUT', type: 'number' })).toBe('accept');
    expect(dialogKeyCommand({ key: 'Enter' }, { tagName: 'BODY' })).toBe('accept');
    expect(dialogKeyCommand({ key: 'Enter' }, null)).toBe('accept');
  });

  it("dialogKeyCommand({key:'Enter'}, {tagName:'SELECT'})는 'accept'이고, BUTTON·SUMMARY·TEXTAREA·A에서는 null이다. 한글 조합 중 Enter와 Ctrl·Cmd·Alt를 함께 누른 Enter는 null이다", () => {
    expect(dialogKeyCommand({ key: 'Enter' }, { tagName: 'SELECT' })).toBe('accept');
    for (const tagName of ['BUTTON', 'SUMMARY', 'TEXTAREA', 'A']) {
      expect(dialogKeyCommand({ key: 'Enter' }, { tagName }), tagName).toBeNull();
    }
    // 한글 조합 중 Enter(select·입력칸·초점 없음 모두)
    expect(dialogKeyCommand({ key: 'Enter', isComposing: true }, { tagName: 'SELECT' })).toBeNull();
    expect(dialogKeyCommand({ key: 'Enter', isComposing: true }, { tagName: 'INPUT', type: 'text' })).toBeNull();
    expect(dialogKeyCommand({ key: 'Enter', isComposing: true }, null)).toBeNull();
    // Ctrl·Cmd·Alt와 함께 누른 Enter
    for (const target of [{ tagName: 'SELECT' }, { tagName: 'INPUT', type: 'number' }, null]) {
      expect(dialogKeyCommand({ key: 'Enter', ctrlKey: true }, target)).toBeNull();
      expect(dialogKeyCommand({ key: 'Enter', metaKey: true }, target)).toBeNull();
      expect(dialogKeyCommand({ key: 'Enter', altKey: true }, target)).toBeNull();
    }
  });

  it('태그 이름이 소문자로 와도 같게 판정한다: select는 확인, button·textarea·a·summary는 기본 동작에 맡긴다', () => {
    expect(dialogKeyCommand({ key: 'Enter' }, { tagName: 'select' })).toBe('accept');
    for (const tagName of ['button', 'summary', 'textarea', 'a']) {
      expect(dialogKeyCommand({ key: 'Enter' }, { tagName }), tagName).toBeNull();
    }
    // 수정 키를 모두 false로 명시해도 확인이다(키 이벤트 객체는 항상 세 값을 가진다)
    expect(dialogKeyCommand({ key: 'Enter', ctrlKey: false, metaKey: false, altKey: false, isComposing: false }, { tagName: 'SELECT' })).toBe(
      'accept',
    );
    // Esc는 select에서도 취소다
    expect(dialogKeyCommand({ key: 'Escape' }, { tagName: 'SELECT' })).toBe('dismiss');
  });

  it('한글 조합 중 Enter, 수정 키를 함께 누른 Enter, 다른 키는 무시한다', () => {
    expect(dialogKeyCommand({ key: 'Enter', isComposing: true }, { tagName: 'INPUT', type: 'text' })).toBeNull();
    expect(dialogKeyCommand({ key: 'Enter', ctrlKey: true }, { tagName: 'INPUT' })).toBeNull();
    expect(dialogKeyCommand({ key: 'Enter', metaKey: true }, { tagName: 'INPUT' })).toBeNull();
    expect(dialogKeyCommand({ key: 'b' }, { tagName: 'INPUT' })).toBeNull();
    expect(dialogKeyCommand({ key: ' ' }, null)).toBeNull();
  });
});

describe('(브라우저) 새 문서 대화상자', () => {
  it('(브라우저) 새 문서 대화상자에서 24 프리셋을 누르고 확인하면 {width:24,height:24}를 돌려주고, 너비가 0이면 확인 버튼이 disabled다 — 24 프리셋', () => {
    const initial = { width: 32, height: 32 };
    const form = applySizePreset(initialNewDocumentForm(initial), 24);
    expect(activePreset(form)).toBe(24);
    expect(newDocumentFormError(form)).toBeNull();
    expect(newDocumentResult(form, initial)).toEqual({ width: 24, height: 24 });
  });

  it('(브라우저) 새 문서 대화상자에서 24 프리셋을 누르고 확인하면 {width:24,height:24}를 돌려주고, 너비가 0이면 확인 버튼이 disabled다 — 너비 0', () => {
    const initial = { width: 32, height: 32 };
    const form = { ...initialNewDocumentForm(initial), width: '0' };
    // 확인 버튼 disabled = 결과가 null(dialog.ts refresh)
    expect(newDocumentResult(form, initial)).toBeNull();
    expect(newDocumentFormError(form)).toBe('너비는 1~512 사이여야 합니다.');
  });

  it('빈칸·소수·범위 밖 높이도 결과가 null이고, 32×40 직접 입력은 그대로 돌려준다', () => {
    const initial = { width: 32, height: 32 };
    const base = initialNewDocumentForm(initial);
    expect(newDocumentResult({ ...base, width: '' }, initial)).toBeNull();
    expect(newDocumentFormError({ ...base, width: '' })).toBe('너비에 숫자를 입력하세요.');
    expect(newDocumentResult({ ...base, height: '12.5' }, initial)).toBeNull();
    expect(newDocumentResult({ ...base, height: '513' }, initial)).toBeNull();
    expect(newDocumentResult({ ...base, width: '32', height: '40' }, initial)).toEqual({ width: 32, height: 40 });
    expect(newDocumentResult({ ...base, width: '1', height: '1' }, initial)).toEqual({ width: 1, height: 1 });
    expect(activePreset({ ...base, width: '32', height: '40' })).toBeNull();
  });

  it('이름은 앞뒤 공백을 빼서 넘기고, 비면 name을 넣지 않는다. initial의 팔레트는 그대로 넘긴다', () => {
    const palette = [{ r: 1, g: 2, b: 3, a: 255 }];
    const initial = { width: 16, height: 16, name: 'hero', palette };
    const form = initialNewDocumentForm(initial);
    expect(form).toEqual({ width: '16', height: '16', name: 'hero' });
    expect(newDocumentResult({ ...form, name: '  run  ' }, initial)).toEqual({ width: 16, height: 16, name: 'run', palette });
    expect(newDocumentResult({ ...form, name: '   ' }, initial)).toEqual({ width: 16, height: 16, palette });
  });

  it('프리셋은 16·24·32·48·64 정사각형이다', () => {
    const base = initialNewDocumentForm({ width: 10, height: 20 });
    for (const size of [16, 24, 32, 48, 64]) {
      expect(applySizePreset(base, size)).toEqual({ width: String(size), height: String(size), name: '' });
    }
  });
});

describe('(브라우저) 내보내기 대화상자 반투명 경고', () => {
  it('(브라우저) 보이는 레이어 불투명도가 0.5면 내보내기 대화상자에 반투명 경고가 보인다', () => {
    const doc = docWithTopLayer(0.5, true);
    expect(translucencyWarning(doc)).toBe('레이어 불투명도가 100% 미만이라 반투명 화소가 생깁니다');
    expect(TRANSLUCENT_LAYER_WARNING).toBe('레이어 불투명도가 100% 미만이라 반투명 화소가 생깁니다');
    expect(translucentLayers(doc).map((l) => l.name)).toEqual(['그림자']);
  });

  it('불투명도 1, 숨긴 0.5 레이어, 불투명도 0 레이어(합성에서 빠짐)는 경고하지 않는다', () => {
    expect(translucencyWarning(docWithTopLayer(1, true))).toBeNull();
    expect(translucencyWarning(docWithTopLayer(0.5, false))).toBeNull();
    expect(translucencyWarning(docWithTopLayer(0, true))).toBeNull();
    expect(translucencyWarning(documentApi.create({ width: 1, height: 1 }))).toBeNull();
  });
});

describe('(브라우저) 게임 엔진 가져오기 설정 표', () => {
  it("(브라우저) 엔진 설정 표에 'Point (no filter)', 'Nearest', 'pixelArt: true', 'nearest' 문구가 있다", () => {
    const text = ENGINE_IMPORT_SETTINGS.map((r) => `${r.engine} ${r.settings}`).join('\n');
    for (const phrase of ['Point (no filter)', 'Nearest', 'pixelArt: true', 'nearest']) {
      expect(text).toContain(phrase);
    }
  });

  it('표의 엔진은 Unity, Godot 4, Phaser 3, PixiJS 8이고 각 줄이 해당 필터 설정을 담는다', () => {
    expect(ENGINE_IMPORT_SETTINGS.map((r) => r.engine)).toEqual(['Unity', 'Godot 4', 'Phaser 3', 'PixiJS 8']);
    const byEngine = new Map(ENGINE_IMPORT_SETTINGS.map((r) => [r.engine, r.settings]));
    expect(byEngine.get('Unity')).toContain('Filter Mode: Point (no filter)');
    expect(byEngine.get('Godot 4')).toContain('Default Texture Filter를 Nearest');
    expect(byEngine.get('Phaser 3')).toContain('pixelArt: true');
    expect(byEngine.get('PixiJS 8')).toContain("scaleMode = 'nearest'");
  });

  it("ENGINE_IMPORT_SETTINGS(또는 바꾼 엔진 안내 목록)의 Phaser 3 문구에 'createFromAseprite'가 없고 'generateFrameNames'와 'pixelArt: true'가 있다. Unity·Godot 4·PixiJS 8 문구는 고치기 전과 같다", () => {
    const byEngine = new Map(ENGINE_IMPORT_SETTINGS.map((r) => [r.engine, r.settings]));
    const phaser = byEngine.get('Phaser 3') ?? '';
    expect(phaser).not.toBe('');
    expect(phaser).not.toContain('createFromAseprite');
    expect(phaser).toContain('generateFrameNames');
    expect(phaser).toContain('pixelArt: true');
    // 다른 엔진 줄에도 createFromAseprite가 남지 않았다
    expect(ENGINE_IMPORT_SETTINGS.some((r) => r.settings.includes('createFromAseprite'))).toBe(false);
    // 고치기 전(ui-dialogs 통과 시점) 문구를 그대로 적었다
    expect(byEngine.get('Unity')).toBe(
      'Texture Type: Sprite (2D and UI), Filter Mode: Point (no filter), Compression: None, ' +
        'Pixels Per Unit: 게임 타일 크기(예: 32), Sprite Mode: Multiple 후 Sprite Editor에서 Grid By Cell Size로 자르기',
    );
    expect(byEngine.get('Godot 4')).toBe(
      '프로젝트 설정 Rendering → Textures → Default Texture Filter를 Nearest로 지정. ' +
        'Sprite2D의 hframes·vframes 또는 AnimatedSprite2D의 SpriteFrames에서 시트를 자른다',
    );
    expect(byEngine.get('PixiJS 8')).toBe("TextureStyle.defaultOptions.scaleMode = 'nearest', 시트 JSON은 Assets.load로 읽는다");
  });

  it('Phaser 3 안내는 load.aseprite로 읽고 anims.create에 줄기+공백 prefix, .png suffix, 0부터 프레임 수 - 1까지를 넘기라고 적는다', () => {
    const phaser = ENGINE_IMPORT_SETTINGS.find((r) => r.engine === 'Phaser 3')?.settings ?? '';
    for (const phrase of [
      'this.load.aseprite(key, png, json)',
      'this.anims.create(',
      "prefix: '{줄기} '",
      "suffix: '.png'",
      'start: 0',
      'end: 프레임 수 - 1',
    ]) {
      expect(phaser).toContain(phrase);
    }
  });
});

describe('시트 JSON 프레임 이름 안내', () => {
  it("이름 'hero/run' 6프레임 문서의 프레임 이름 안내는 'hero_run 0.png'와 'hero_run 5.png'를 포함하고, 이름 'hero' 1프레임 문서의 안내는 'hero 0.png'만 보인다", () => {
    const run = docWithFrames(32, 32, 6, 'hero/run');
    expect(documentApi.validate(run)).toEqual([]);
    const runText = sheetFrameNamesText(run);
    expect(runText).toContain('hero_run 0.png');
    expect(runText).toContain('hero_run 5.png');
    expect(runText).toBe('프레임 이름: hero_run 0.png ~ hero_run 5.png');

    const hero = docWithFrames(32, 32, 1, 'hero');
    expect(documentApi.validate(hero)).toEqual([]);
    const heroText = sheetFrameNamesText(hero);
    expect(heroText).toBe('프레임 이름: hero 0.png');
    // 범위 표시(~)나 다른 번호가 없다
    expect(heroText).not.toContain('~');
    expect(heroText).not.toContain('hero 1.png');
  });

  it('프레임 이름 안내의 첫 이름과 마지막 이름은 같은 문서의 exportApi.sheet(…).data.frames[0].filename, frames[n-1].filename과 같다', () => {
    const cases: { doc: PixelDocument; first: string; last: string }[] = [
      { doc: docWithFrames(8, 8, 6, 'hero/run'), first: 'hero_run 0.png', last: 'hero_run 5.png' },
      { doc: docWithFrames(8, 8, 1, 'hero'), first: 'hero 0.png', last: 'hero 0.png' },
      // 줄기 규칙의 가장자리: 앞뒤 '.'·공백은 지우고 안쪽 공백은 둔다, 모두 지워지면 'sprite'
      { doc: docWithFrames(4, 4, 3, '.달리기 1:a.'), first: '달리기 1_a 0.png', last: '달리기 1_a 2.png' },
      { doc: docWithFrames(1, 1, 2, '..'), first: 'sprite 0.png', last: 'sprite 1.png' },
    ];
    // 배율·배치·간격은 프레임 이름에 영향이 없다
    const optionsList: SpriteSheetOptions[] = [
      { layout: { kind: 'horizontal' }, scale: 1, padding: 0 },
      { layout: { kind: 'grid', columns: 2 }, scale: 2, padding: 1 },
    ];
    for (const { doc, first, last } of cases) {
      expect(documentApi.validate(doc)).toEqual([]);
      const range = sheetFrameNameRange(doc);
      expect(range).toEqual({ first, last });
      for (const opts of optionsList) {
        const frames = exportApi.sheet(doc, opts).data.frames;
        expect(frames).toHaveLength(doc.frames.length);
        expect(range.first).toBe(frames[0].filename);
        expect(range.last).toBe(frames[frames.length - 1].filename);
      }
      expect(sheetFrameNamesText(doc)).toContain(first);
      expect(sheetFrameNamesText(doc)).toContain(last);
    }
  });

  it('sheetFrameName은 번호마다 {줄기} {i}.png이고 시트 JSON의 모든 프레임 이름과 같다', () => {
    const doc = docWithFrames(4, 4, 4, 'hero/run');
    expect([0, 1, 2, 3].map((i) => sheetFrameName(doc, i))).toEqual([
      'hero_run 0.png',
      'hero_run 1.png',
      'hero_run 2.png',
      'hero_run 3.png',
    ]);
    const filenames = exportApi.sheet(doc, { layout: { kind: 'horizontal' }, scale: 1, padding: 0 }).data.frames.map((f) => f.filename);
    expect(filenames).toEqual(['hero_run 0.png', 'hero_run 1.png', 'hero_run 2.png', 'hero_run 3.png']);
  });

  it('시트 대화상자 본문이 프레임 이름 안내를 엔진 표 바로 아래에 넣는다(export-dialog.ts 소스 확인)', () => {
    const code = stripComments(readSource('./export-dialog.ts'));
    // buildSheetExportBody의 el.append 인자에서 엔진 표 다음이 frameNames다
    expect(code).toMatch(/engineSettings\(kit, true\),\s*frameNames,?\s*\)/);
    expect(code).toMatch(/frameNames = kit\.el\('p', 'pxe-dialog-note', sheetFrameNamesText\(doc\)\)/);
    expect(code).toMatch(/frameNames\.dataset\.field = 'frame-names'/);
  });
});

describe('(브라우저) 내보내기 대화상자 Enter 확인', () => {
  it('(브라우저) PNG 내보내기 대화상자를 연 뒤 다른 곳을 누르지 않고 Enter를 누르면 대화상자가 닫히고 PNG 파일 하나를 내려받는다', async () => {
    // 첫 초점은 배율 select다(dialog.ts openFrame의 첫 입력칸 초점). 그 상태의 Enter를 진행 상태에 넘긴다
    const doc = docWithFrames(8, 8, 3, 'hero');
    const form = initialPngForm(doc, { scale: 1, frameIndex: 2 });
    const stack = createDialogStack();
    let removed = 0;
    const session = stack.open(() => pngExportResult(doc, form), () => (removed += 1));
    expect(session.handleKey({ key: 'Enter' }, { tagName: 'SELECT' })).toBe(true);
    expect(removed).toBe(1);
    expect(stack.isOpen()).toBe(false);
    const opts = await session.done;
    expect(opts).toEqual({ scale: 1, frameIndex: 2 });
    if (opts === null) throw new Error('옵션이 null');
    // file-actions의 exportPng는 이 옵션으로 exportApi.png 파일 하나를 내려받는다
    const file = exportApi.png(doc, opts);
    expect(file.filename).toBe('hero.png');
    expect(file.mime).toBe('image/png');
  });

  it('(브라우저) 시트 내보내기 대화상자를 연 뒤 바로 Enter를 누르면 대화상자가 닫히고 PNG·JSON 두 파일을 내려받는다', async () => {
    // 첫 초점은 배치 select다
    const doc = docWithFrames(8, 8, 6, 'hero/run');
    const form = initialSheetForm(doc, { layout: { kind: 'horizontal' }, scale: 1, padding: 0 });
    const stack = createDialogStack();
    let removed = 0;
    const session = stack.open(() => sheetExportResult(form), () => (removed += 1));
    expect(session.handleKey({ key: 'Enter' }, { tagName: 'SELECT' })).toBe(true);
    expect(removed).toBe(1);
    expect(stack.isOpen()).toBe(false);
    const opts = await session.done;
    expect(opts).toEqual({ layout: { kind: 'horizontal' }, scale: 1, padding: 0 });
    if (opts === null) throw new Error('옵션이 null');
    // file-actions의 exportSheet는 sheet.png와 sheet.json 두 파일을 내려받는다
    const sheet = exportApi.sheet(doc, opts);
    expect([sheet.png.filename, sheet.json.filename]).toEqual(['hero_run-sheet.png', 'hero_run-sheet.json']);
  });

  it('(브라우저) 대화상자의 취소 버튼에 초점을 두고 Enter를 누르면 취소된다(확인으로 처리되지 않는다)', async () => {
    const doc = docWithFrames(8, 8, 1, 'hero');
    const stack = createDialogStack();
    let removed = 0;
    let resultCalls = 0;
    const session = stack.open(
      () => {
        resultCalls += 1;
        return pngExportResult(doc, { scale: 1, frameIndex: 0 });
      },
      () => (removed += 1),
    );
    // 버튼의 Enter는 처리하지 않은 키로 돌려준다 → 브라우저가 버튼을 누른다(취소 버튼 click → dismiss)
    expect(session.handleKey({ key: 'Enter' }, { tagName: 'BUTTON' })).toBe(false);
    expect(resultCalls).toBe(0);
    expect(removed).toBe(0);
    expect(session.isOpen()).toBe(true);
    // 취소 버튼 click 처리기(dialog.ts openFrame)가 부르는 것
    session.dismiss();
    await expect(session.done).resolves.toBeNull();
    expect(resultCalls).toBe(0);
    expect(removed).toBe(1);
  });
});

describe('PNG 내보내기 입력', () => {
  it('프레임 기본값은 initial.frameIndex이고 확인하면 배율과 프레임을 그대로 돌려준다', () => {
    const doc = docWithFrames(32, 32, 6);
    const form = initialPngForm(doc, { scale: 2, frameIndex: 3 });
    expect(form).toEqual({ scale: 2, frameIndex: 3 });
    expect(pngExportResult(doc, form)).toEqual({ scale: 2, frameIndex: 3 });
  });

  it('범위 밖 프레임은 문서 안으로 자르고, 프레임이 하나뿐인 문서는 0번이다. 잘못된 배율은 1로 시작한다', () => {
    const six = docWithFrames(32, 32, 6);
    expect(initialPngForm(six, { scale: 1, frameIndex: 10 })).toEqual({ scale: 1, frameIndex: 5 });
    expect(initialPngForm(six, { scale: 1, frameIndex: -2 })).toEqual({ scale: 1, frameIndex: 0 });
    const one = docWithFrames(32, 32, 1);
    expect(initialPngForm(one, { scale: 0, frameIndex: 3 })).toEqual({ scale: 1, frameIndex: 0 });
    expect(pngExportResult(one, { scale: 1.5, frameIndex: 0 })).toBeNull();
    expect(pngExportResult(one, { scale: 1, frameIndex: 1 })).toBeNull();
  });

  it('배율 선택지는 1·2·4·8이고, 처음 배율이 목록에 없으면(3) 넣어 정렬한다', () => {
    expect(scaleChoices(2)).toEqual([1, 2, 4, 8]);
    expect(scaleChoices(3)).toEqual([1, 2, 3, 4, 8]);
    expect(scaleChoices(1.5)).toEqual([1, 2, 4, 8]);
  });
});

describe('시트 내보내기 입력', () => {
  const six = docWithFrames(32, 32, 6);

  it('가로 한 줄로 시작하면 격자 열 수 기본값은 3(6프레임)이고, 확인하면 가로 한 줄 옵션을 돌려준다', () => {
    const form = initialSheetForm(six, { layout: { kind: 'horizontal' }, scale: 1, padding: 0 });
    expect(form).toEqual({ layout: 'horizontal', columns: '3', scale: 1, padding: '0' });
    expect(sheetExportResult(form)).toEqual({ layout: { kind: 'horizontal' }, scale: 1, padding: 0 });
  });

  it('격자 4열·간격 1을 고르면 그 옵션을 돌려주고 결과 크기는 131 × 65다', () => {
    const form: SheetExportForm = { layout: 'grid', columns: '4', scale: 1, padding: '1' };
    const opts = sheetExportResult(form);
    expect(opts).toEqual({ layout: { kind: 'grid', columns: 4 }, scale: 1, padding: 1 });
    if (opts === null) throw new Error('옵션이 null');
    expect(sheetSizeText(six, opts)).toBe('131 × 65');
  });

  it('간격 빈칸·음수·소수·257, 격자 열 수 0·빈칸은 오류이고 결과가 null이다. 가로 한 줄이면 열 수를 검사하지 않는다', () => {
    const ok: SheetExportForm = { layout: 'grid', columns: '2', scale: 2, padding: '0' };
    expect(sheetFormError(ok)).toBeNull();
    for (const padding of ['', '-1', '1.5', '257']) {
      expect(sheetFormError({ ...ok, padding })).toMatch(/간격/);
      expect(sheetExportResult({ ...ok, padding })).toBeNull();
    }
    expect(sheetFormError({ ...ok, padding: '256' })).toBeNull();
    for (const columns of ['0', '', '2.5']) {
      expect(sheetFormError({ ...ok, columns })).toMatch(/열 수/);
    }
    expect(sheetFormError({ ...ok, layout: 'horizontal', columns: '0' })).toBeNull();
  });

  it('처음 옵션이 격자면 열 수와 간격을 그대로 보여 준다', () => {
    expect(initialSheetForm(six, { layout: { kind: 'grid', columns: 5 }, scale: 4, padding: 2 })).toEqual({
      layout: 'grid',
      columns: '5',
      scale: 4,
      padding: '2',
    });
  });
});

describe('브라우저 기본 대화상자 금지와 CSS 변수', () => {
  it('dialog.ts·new-document-dialog.ts·export-dialog.ts의 코드(주석 제외)에 브라우저 전역 alert()·confirm()·prompt() 호출이 없다(window. 접두 유무와 관계없이)', () => {
    // 앞이 '.'이 아닌 호출(전역 호출)과 window·globalThis·self 접두 호출을 찾는다. 객체의 메서드 호출(stack.confirm 등)은 제외
    const bare = /(^|[^.\w$])(alert|confirm|prompt)\s*\(/m;
    const prefixed = /\b(window|globalThis|self)\s*(\.\s*|\[\s*['"])(alert|confirm|prompt)\b/m;
    for (const file of ['./dialog.ts', './new-document-dialog.ts', './export-dialog.ts']) {
      const code = stripComments(readSource(file));
      expect(code.length).toBeGreaterThan(0);
      expect(code.match(bare), file).toBeNull();
      expect(code.match(prefixed), file).toBeNull();
    }
    // 검사식이 실제 호출을 잡는지 확인
    expect('if (confirm("x")) {}'.match(bare)).not.toBeNull();
    expect('window.alert("x")'.match(prefixed)).not.toBeNull();
    expect('session.confirm()'.match(bare)).toBeNull();
  });

  it("dialog.css에서 var(--…)로 쓰는 이름은 모두 계약 UI_THEME_VARS의 키이고, dialog.css에 '--pxe-'로 시작하는 변수 정의(이름: 값)가 없다(파일 검색으로 확인)", () => {
    const css = readSource('./dialog.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const used = [...css.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    const keys = new Set(Object.keys(UI_THEME_VARS));
    expect(used.filter((name) => !keys.has(name))).toEqual([]);
    // 정의는 '{'·';'·줄 시작 뒤에 오는 '--pxe-이름:' 형태다. var(--pxe-…)는 '(' 뒤라 걸리지 않는다
    expect(css.match(/(^|[{;\s])--pxe-[\w-]+\s*:/m)).toBeNull();
  });

  it('dialog.ts는 Node에서 import해도 DOM에 접근하지 않는다(모듈 최상위에서 document를 읽지 않음)', () => {
    expect(typeof globalThis.document).toBe('undefined');
    expect(typeof dialogsApi.create).toBe('function');
  });
});
