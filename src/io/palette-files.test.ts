import { describe, expect, it } from 'vitest';
import type { PaletteFormat, RGBA } from '../core/types';
import { paletteFilesApi } from './palette-files';

// 기대값은 손으로 적는다. 구현과 같은 계산으로 만들지 않는다.

const CYAN: RGBA = { r: 8, g: 248, b: 248, a: 255 };
const MAGENTA: RGBA = { r: 200, g: 8, b: 248, a: 255 };

// 참고 화풍 8색: #080808, #08f8f8, #c808f8, #f8f8f8, #c8c8d8, #181828, #f8e8c8, #f8d808
const REF8: RGBA[] = [
  { r: 8, g: 8, b: 8, a: 255 },
  { r: 8, g: 248, b: 248, a: 255 },
  { r: 200, g: 8, b: 248, a: 255 },
  { r: 248, g: 248, b: 248, a: 255 },
  { r: 200, g: 200, b: 216, a: 255 },
  { r: 24, g: 24, b: 40, a: 255 },
  { r: 248, g: 232, b: 200, a: 255 },
  { r: 248, g: 216, b: 8, a: 255 },
];

describe('paletteFilesApi.parse hex', () => {
  it("'08f8f8', '#C808F8', 빈 줄, 'zzz', '08f8f8'을 한 줄씩 담은 hex 텍스트를 parse하면 colors는 [#08f8f8, #c808f8], skippedDuplicates 1, invalidLines 1이다", () => {
    const r = paletteFilesApi.parse('08f8f8\n#C808F8\n\nzzz\n08f8f8\n', 'hex');
    expect(r.colors).toEqual([CYAN, MAGENTA]);
    expect(r.skippedDuplicates).toBe(1);
    expect(r.invalidLines).toBe(1);
    expect(r.error).toBeUndefined();
  });

  it('윈도 줄바꿈, BOM, 앞뒤 공백이 있어도 같은 색을 읽는다', () => {
    const r = paletteFilesApi.parse('﻿  08F8F8  \r\nc808f8\r\n', 'hex');
    expect(r.colors).toEqual([CYAN, MAGENTA]);
    expect(r.invalidLines).toBe(0);
    expect(r.skippedDuplicates).toBe(0);
  });

  it('rrggbb가 아닌 3자리·8자리·7자리 줄은 invalidLines로 센다', () => {
    const r = paletteFilesApi.parse('0f8\n08f8f880\n08f8f8f\n08f8f8\n', 'hex');
    expect(r.colors).toEqual([CYAN]);
    expect(r.invalidLines).toBe(3);
  });

  it('한 단계만 다른 두 색은 중복이 아니다', () => {
    const r = paletteFilesApi.parse('08f8f8\n08f8f9\n', 'hex');
    expect(r.colors).toEqual([CYAN, { r: 8, g: 248, b: 249, a: 255 }]);
    expect(r.skippedDuplicates).toBe(0);
  });

  it('색을 하나도 읽지 못한 hex 파일은 colors []와 error 문구를 돌려준다', () => {
    const empty = paletteFilesApi.parse('', 'hex');
    expect(empty.colors).toEqual([]);
    expect(empty.error).toMatch(/[가-힣]/);
    const junk = paletteFilesApi.parse('zzz\nhello\n', 'hex');
    expect(junk.colors).toEqual([]);
    expect(junk.invalidLines).toBe(2);
    expect(junk.error).toMatch(/[가-힣]/);
  });
});

describe('paletteFilesApi.parse gpl', () => {
  it("gpl 텍스트에서 '#' 주석, Name 줄, Columns 줄은 무시하고, '  8 248 248 cyan'은 #08f8f8로 읽으며, '300 0 0'은 invalidLines로 센다", () => {
    const text = [
      'GIMP Palette',
      'Name: neon',
      'Columns: 4',
      '#',
      '# 주석 줄',
      '  8 248 248 cyan',
      '300 0 0',
      '200   8 248\tmagenta pink',
      '',
    ].join('\n');
    const r = paletteFilesApi.parse(text, 'gpl');
    expect(r.colors).toEqual([CYAN, MAGENTA]);
    expect(r.invalidLines).toBe(1);
    expect(r.skippedDuplicates).toBe(0);
    expect(r.error).toBeUndefined();
  });

  it('gpl에서 값이 세 개보다 적거나 음수·소수인 줄은 invalidLines로 세고, 중복 색은 처음 것만 남긴다', () => {
    const text = ['GIMP Palette', '8 248', '-1 0 0', '8.0 248 248', '8 248 248 a', '8 248 248 b', '200 8 248'].join('\n');
    const r = paletteFilesApi.parse(text, 'gpl');
    expect(r.colors).toEqual([CYAN, MAGENTA]);
    expect(r.invalidLines).toBe(3);
    expect(r.skippedDuplicates).toBe(1);
  });

  it("'GIMP Palette' 머리글이 없는 gpl 텍스트는 colors []와 error 문구를 돌려준다", () => {
    const r = paletteFilesApi.parse('Name: neon\n8 248 248 cyan\n', 'gpl');
    expect(r.colors).toEqual([]);
    expect(r.error).toMatch(/[가-힣]/);
    expect(r.error).toContain('GIMP Palette');
  });

  it('윈도 줄바꿈으로 저장한 gpl도 읽는다', () => {
    const r = paletteFilesApi.parse('GIMP Palette\r\nName: x\r\n8 248 248\tcyan\r\n', 'gpl');
    expect(r.colors).toEqual([CYAN]);
    expect(r.invalidLines).toBe(0);
  });

  it('머리글만 있고 색이 없는 gpl은 colors []와 error 문구를 돌려준다', () => {
    const r = paletteFilesApi.parse('GIMP Palette\nName: empty\nColumns: 8\n#\n', 'gpl');
    expect(r.colors).toEqual([]);
    expect(r.error).toMatch(/[가-힣]/);
  });
});

describe('paletteFilesApi.format', () => {
  it('hex는 소문자 rrggbb 줄과 끝 줄바꿈이다', () => {
    expect(paletteFilesApi.format([CYAN, MAGENTA], 'hex', 'neon')).toBe('08f8f8\nc808f8\n');
  });

  it("gpl은 'GIMP Palette\\nName: {name}\\nColumns: 8\\n#\\n' 머리글 뒤에 'R G B\\t#rrggbb' 줄이다", () => {
    expect(paletteFilesApi.format([{ r: 8, g: 8, b: 8, a: 255 }, CYAN], 'gpl', 'neon')).toBe(
      'GIMP Palette\nName: neon\nColumns: 8\n#\n8 8 8\t#080808\n8 248 248\t#08f8f8\n',
    );
  });

  it('저장할 때 알파를 버린다(RGB만 쓴다)', () => {
    const half: RGBA = { r: 8, g: 248, b: 248, a: 128 };
    expect(paletteFilesApi.format([half], 'hex', 'x')).toBe('08f8f8\n');
    expect(paletteFilesApi.format([half], 'gpl', 'x')).toBe('GIMP Palette\nName: x\nColumns: 8\n#\n8 248 248\t#08f8f8\n');
    expect(paletteFilesApi.parse(paletteFilesApi.format([half], 'hex', 'x'), 'hex').colors).toEqual([CYAN]);
  });

  it('팔레트 이름의 줄바꿈은 공백으로 바꿔 머리글이 깨지지 않는다', () => {
    const text = paletteFilesApi.format([CYAN], 'gpl', 'a\nb');
    expect(text).toBe('GIMP Palette\nName: a b\nColumns: 8\n#\n8 248 248\t#08f8f8\n');
    expect(paletteFilesApi.parse(text, 'gpl').colors).toEqual([CYAN]);
  });
});

describe('paletteFilesApi 왕복', () => {
  it('참고 화풍 8색(#080808, #08f8f8, #c808f8, #f8f8f8, #c8c8d8, #181828, #f8e8c8, #f8d808)을 hex·gpl 각각 format→parse하면 순서와 값이 같다', () => {
    const hex = paletteFilesApi.format(REF8, 'hex', 'ref');
    expect(hex).toBe('080808\n08f8f8\nc808f8\nf8f8f8\nc8c8d8\n181828\nf8e8c8\nf8d808\n');
    const fromHex = paletteFilesApi.parse(hex, 'hex');
    expect(fromHex.colors).toEqual([
      { r: 8, g: 8, b: 8, a: 255 },
      { r: 8, g: 248, b: 248, a: 255 },
      { r: 200, g: 8, b: 248, a: 255 },
      { r: 248, g: 248, b: 248, a: 255 },
      { r: 200, g: 200, b: 216, a: 255 },
      { r: 24, g: 24, b: 40, a: 255 },
      { r: 248, g: 232, b: 200, a: 255 },
      { r: 248, g: 216, b: 8, a: 255 },
    ]);
    expect(fromHex.skippedDuplicates).toBe(0);
    expect(fromHex.invalidLines).toBe(0);
    expect(fromHex.error).toBeUndefined();

    const gpl = paletteFilesApi.format(REF8, 'gpl', 'ref');
    const fromGpl = paletteFilesApi.parse(gpl, 'gpl');
    expect(fromGpl.colors).toEqual(fromHex.colors);
    expect(fromGpl.skippedDuplicates).toBe(0);
    expect(fromGpl.invalidLines).toBe(0);
    expect(fromGpl.error).toBeUndefined();
  });

  it('1색 팔레트도 hex·gpl 왕복하면 같다', () => {
    const formats: PaletteFormat[] = ['hex', 'gpl'];
    for (const fmt of formats) {
      expect(paletteFilesApi.parse(paletteFilesApi.format([MAGENTA], fmt, 'one'), fmt).colors).toEqual([MAGENTA]);
    }
  });
});

describe('paletteFilesApi.detectFormat', () => {
  it("detectFormat('a.HEX')는 'hex', detectFormat('b.gpl')은 'gpl', detectFormat('c.txt')는 null이다", () => {
    expect(paletteFilesApi.detectFormat('a.HEX')).toBe('hex');
    expect(paletteFilesApi.detectFormat('b.gpl')).toBe('gpl');
    expect(paletteFilesApi.detectFormat('c.txt')).toBeNull();
  });

  it('확장자가 끝에 있을 때만 형식으로 본다', () => {
    expect(paletteFilesApi.detectFormat('neon.GPL')).toBe('gpl');
    expect(paletteFilesApi.detectFormat('neon.hex.txt')).toBeNull();
    expect(paletteFilesApi.detectFormat('hex')).toBeNull();
    expect(paletteFilesApi.detectFormat('')).toBeNull();
  });
});
