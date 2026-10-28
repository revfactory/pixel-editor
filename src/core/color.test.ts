import { describe, expect, it } from 'vitest';
import { colorApi } from './color';
import type { RGBA } from './types';

describe('colorApi.parseHex', () => {
  it("parseHex('#0F8')는 {r:0,g:255,b:136,a:255}, parseHex('#08F8F8')는 {r:8,g:248,b:248,a:255}, parseHex('#08f8f880')의 a는 128이다", () => {
    expect(colorApi.parseHex('#0F8')).toEqual({ r: 0, g: 255, b: 136, a: 255 });
    expect(colorApi.parseHex('#08F8F8')).toEqual({ r: 8, g: 248, b: 248, a: 255 });
    const half = colorApi.parseHex('#08f8f880');
    expect(half).not.toBeNull();
    expect(half?.a).toBe(128);
    expect(half).toEqual({ r: 8, g: 248, b: 248, a: 128 });
  });

  it('대소문자를 가리지 않고 앞뒤 공백을 허용한다', () => {
    expect(colorApi.parseHex('  #AbCdEf  ')).toEqual({ r: 171, g: 205, b: 239, a: 255 });
    expect(colorApi.parseHex('\t#abc\n')).toEqual({ r: 170, g: 187, b: 204, a: 255 });
    expect(colorApi.parseHex('#00000000')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(colorApi.parseHex('#FFFFFFFF')).toEqual({ r: 255, g: 255, b: 255, a: 255 });
  });

  it("parseHex('08f8f8'), parseHex('#12345'), parseHex('#gg0000')은 null이다", () => {
    expect(colorApi.parseHex('08f8f8')).toBeNull();
    expect(colorApi.parseHex('#12345')).toBeNull();
    expect(colorApi.parseHex('#gg0000')).toBeNull();
  });

  it('계약에 없는 길이와 형식은 null이다', () => {
    for (const bad of ['', '#', '#1', '#12', '#1234', '#1234567', '#123456789', '# 123', '#12 345', '##123', '#-12', '0x123456', 'rgb(1,2,3)']) {
      expect(colorApi.parseHex(bad), bad).toBeNull();
    }
  });
});

describe('colorApi.toHex', () => {
  it("toHex({r:8,g:248,b:248,a:255})는 '#08f8f8', a가 128이면 '#08f8f880'이고, 표본 색 6개에서 parseHex(toHex(c))가 c와 같다", () => {
    expect(colorApi.toHex({ r: 8, g: 248, b: 248, a: 255 })).toBe('#08f8f8');
    expect(colorApi.toHex({ r: 8, g: 248, b: 248, a: 128 })).toBe('#08f8f880');

    const samples: RGBA[] = [
      { r: 0, g: 0, b: 0, a: 0 },
      { r: 255, g: 255, b: 255, a: 255 },
      { r: 8, g: 8, b: 8, a: 255 },
      { r: 200, g: 8, b: 248, a: 1 },
      { r: 16, g: 32, b: 15, a: 254 },
      { r: 171, g: 205, b: 239, a: 128 },
    ];
    for (const c of samples) {
      expect(colorApi.parseHex(colorApi.toHex(c)), JSON.stringify(c)).toEqual(c);
    }
  });

  it('출력은 소문자이고 알파 255면 6자리, 아니면 8자리다', () => {
    expect(colorApi.toHex({ r: 171, g: 205, b: 239, a: 255 })).toBe('#abcdef');
    expect(colorApi.toHex({ r: 0, g: 0, b: 0, a: 0 })).toBe('#00000000');
    expect(colorApi.toHex({ r: 1, g: 2, b: 3, a: 254 })).toBe('#010203fe');
  });
});

describe('colorApi.equals', () => {
  it('r,g,b,a 네 값이 모두 같을 때만 true다', () => {
    const base: RGBA = { r: 8, g: 8, b: 8, a: 255 };
    expect(colorApi.equals(base, { r: 8, g: 8, b: 8, a: 255 })).toBe(true);
    expect(colorApi.equals(base, { r: 9, g: 8, b: 8, a: 255 })).toBe(false);
    expect(colorApi.equals(base, { r: 8, g: 9, b: 8, a: 255 })).toBe(false);
    expect(colorApi.equals(base, { r: 8, g: 8, b: 9, a: 255 })).toBe(false);
    expect(colorApi.equals(base, { r: 8, g: 8, b: 8, a: 254 })).toBe(false);
  });
});
