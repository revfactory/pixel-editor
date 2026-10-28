// 통합 검증(qa-inspector) 확인용 테스트: 화면 없이 판정할 수 있는 모듈 경계 대조.
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { colorApi } from '../../src/core/color';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import { DEFAULT_PALETTE, FILE_ACTION_TYPES, TOOL_IDS, ZOOM_LEVELS } from '../../src/core/types';
import type { CoreAction, RGBA } from '../../src/core/types';
import { DEBUG_RUN_BLOCKED_TYPES } from '../../src/debug/types';
import { fileNameApi } from '../../src/io/filename';
import { paletteFilesApi } from '../../src/io/palette-files';
import { projectApi } from '../../src/io/project';
import { viewportApi } from '../../src/render/viewport';
import { toolRegistryApi } from '../../src/tools/registry';
import { ALT_EYEDROPPER_TOOLS } from '../../src/tools/types';
import { canvasInputApi } from '../../src/ui/canvas-input';
import { keymapApi } from '../../src/ui/keymap';
import { DEFAULT_KEYMAP } from '../../src/ui/types';

describe('B17 줌 단계: actions(view.zoomIn·zoomOut)와 viewport.stepZoom이 같은 규칙', () => {
  it('ZOOM_LEVELS의 모든 값에서 다음·이전 단계가 같다', () => {
    const rows: string[] = [];
    for (const z of ZOOM_LEVELS) {
      for (const dir of [1, -1] as const) {
        const store = storeApi.create(documentApi.create({ width: 32, height: 32 }));
        store.set({ view: { ...store.getState().view, zoom: z, panX: 10, panY: -7 } });
        actionsApi.apply(store, { type: dir === 1 ? 'view.zoomIn' : 'view.zoomOut' });
        const viaAction = store.getState().view.zoom;
        const viaViewport = viewportApi.stepZoom(z, dir);
        if (viaAction !== viaViewport) rows.push(`${z} ${dir}: action ${viaAction}, viewport ${viaViewport}`);
      }
    }
    expect(rows).toEqual([]);
  });
  it('키보드 줌의 pan은 장치 화소 정수(round(pan × z\'/z))', () => {
    const store = storeApi.create(documentApi.create({ width: 32, height: 32 }));
    store.set({ view: { zoom: 3, panX: 7, panY: -5, showGrid: true } });
    actionsApi.apply(store, { type: 'view.zoomIn' });
    expect(store.getState().view).toEqual({ zoom: 4, panX: 9, panY: -7, showGrid: true });
  });
});

describe('B18 단축키 표', () => {
  it('같은 code·수정 키 조합이 두 번 나오지 않는다', () => {
    expect(keymapApi.findConflicts(DEFAULT_KEYMAP)).toEqual([]);
  });
  it('표의 모든 액션이 디스패처에서 "알 수 없는 액션"이 되지 않는다(CoreAction은 actionsApi, FileAction은 FILE_ACTION_TYPES)', () => {
    const store = storeApi.create(documentApi.create({ width: 32, height: 32 }));
    const unknown: string[] = [];
    for (const b of DEFAULT_KEYMAP) {
      if ((FILE_ACTION_TYPES as readonly string[]).includes(b.action.type)) continue;
      const r = actionsApi.apply(store, b.action as CoreAction);
      if (!r.ok && /알 수 없는/.test(r.message ?? '')) unknown.push(b.action.type);
    }
    expect(unknown).toEqual([]);
  });
  it('tool.select 단축키가 가리키는 도구가 모두 등록부에 있고 TOOL_IDS 전부에 단축키가 있다', () => {
    const reg = toolRegistryApi.create();
    const keyed = DEFAULT_KEYMAP.flatMap((b) => (b.action.type === 'tool.select' ? [b.action.tool] : []));
    expect(keyed.every((t) => reg[t] !== undefined && reg[t].id === t)).toBe(true);
    expect([...TOOL_IDS].sort()).toEqual([...new Set(keyed)].sort());
  });
  it('Alt만 누르면 스포이트, Alt+Shift·Alt+Ctrl은 그대로(ALT_EYEDROPPER_TOOLS 전부)', () => {
    for (const t of ALT_EYEDROPPER_TOOLS) {
      expect(canvasInputApi.pointerTool(t, { alt: true, ctrl: false, shift: false })).toBe('eyedropper');
      expect(canvasInputApi.pointerTool(t, { alt: true, ctrl: false, shift: true })).toBe(t);
      expect(canvasInputApi.pointerTool(t, { alt: true, ctrl: true, shift: false })).toBe(t);
    }
    expect(canvasInputApi.pointerTool('select', { alt: true, ctrl: false, shift: false })).toBe('select');
  });
  it('Alt+N 단축키가 있어도 Alt 단독 판정과 겹치지 않는다(match는 alt=true 항목만 Alt+N으로 고른다)', () => {
    const ev = { code: 'KeyN', key: '˜', ctrlKey: false, metaKey: false, shiftKey: false, altKey: true };
    expect(keymapApi.match(ev, DEFAULT_KEYMAP)?.action.type).toBe('frame.duplicate');
    expect(keymapApi.match({ ...ev, altKey: false, key: 'ㅜ' }, DEFAULT_KEYMAP)).toBeNull();
  });
});

describe('B12·B32 디스패처·디버그 훅 목록', () => {
  it('FILE_ACTION_TYPES는 FileAction 9종, 디버그 훅 차단 목록은 그중 대화상자·파일 선택·내려받기 7종', () => {
    expect([...FILE_ACTION_TYPES].sort()).toEqual(
      ['autosave.discard', 'autosave.restore', 'file.exportPng', 'file.exportSheet', 'file.new', 'file.open', 'file.save', 'palette.export', 'palette.import'],
    );
    expect(DEBUG_RUN_BLOCKED_TYPES.every((t) => FILE_ACTION_TYPES.includes(t))).toBe(true);
    expect(DEBUG_RUN_BLOCKED_TYPES).not.toContain('autosave.restore');
  });
});

describe('B1 색 문자열 ↔ RGBA: 모든 경로가 같은 형식', () => {
  const colors: RGBA[] = [
    ...DEFAULT_PALETTE,
    { r: 0, g: 0, b: 0, a: 0 },
    { r: 255, g: 255, b: 255, a: 128 },
    { r: 0x0a, g: 0xbc, b: 0xde, a: 1 },
  ];
  it('toHex는 소문자, 알파 255면 6자리·아니면 8자리, parseHex로 되돌아온다', () => {
    for (const c of colors) {
      const h = colorApi.toHex(c);
      expect(h).toMatch(c.a === 255 ? /^#[0-9a-f]{6}$/ : /^#[0-9a-f]{8}$/);
      expect(colorApi.parseHex(h)).toEqual(c);
      expect(colorApi.parseHex(h.toUpperCase())).toEqual(c);
    }
  });
  it('프로젝트 팔레트는 toHex 형식으로 저장되고 알파까지 왕복한다', () => {
    const doc = documentApi.create({ width: 2, height: 2, palette: colors });
    const text = projectApi.serialize(doc);
    const raw = JSON.parse(text) as { palette: string[] };
    expect(raw.palette).toEqual(colors.map((c) => colorApi.toHex(c)));
    const back = projectApi.parse(text);
    expect(back.ok && back.doc.palette).toEqual(colors);
  });
  it('팔레트 .hex 줄은 #을 붙여 colorApi.parseHex로 읽은 결과와 같다(대소문자 무관)', () => {
    const text = 'AbCdEf\n#0a0B0c\n';
    const r = paletteFilesApi.parse(text, 'hex');
    expect(r.colors).toEqual([colorApi.parseHex('#abcdef'), colorApi.parseHex('#0a0b0c')]);
  });
});

describe('B36 파일 이름 줄기', () => {
  it('팔레트 .gpl 안의 Name: 값이 UI(file-actions: 줄기)와 디버그 훅(hook: 문서 이름)에서 다르다(관찰)', () => {
    const name = 'hero/run:1';
    const viaUi = paletteFilesApi.format(DEFAULT_PALETTE, 'gpl', fileNameApi.stem(name)).split('\n')[1];
    const viaHook = paletteFilesApi.format(DEFAULT_PALETTE, 'gpl', name).split('\n')[1];
    expect(viaUi).toBe('Name: hero_run_1');
    expect(viaHook).toBe('Name: hero/run:1');
  });
});
