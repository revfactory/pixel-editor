import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fileNameApi } from './filename';

const { stem } = fileNameApi;

describe('fileNameApi.stem 예약 문자', () => {
  it("fileNameApi.stem('hero/run:1')은 'hero_run_1', stem('a*b?c')는 'a_b_c', stem('x<y>z|w')는 'x_y_z_w', 역슬래시가 든 stem('p\\\\q')는 'p_q', stem('say\"hi\"')는 'say_hi_'다", () => {
    expect(stem('hero/run:1')).toBe('hero_run_1');
    expect(stem('a*b?c')).toBe('a_b_c');
    expect(stem('x<y>z|w')).toBe('x_y_z_w');
    expect(stem('p\\q')).toBe('p_q');
    expect(stem('say"hi"')).toBe('say_hi_');
  });

  it('예약 문자 아홉 개는 각각 _ 하나로 바뀐다', () => {
    expect(stem('a\\b')).toBe('a_b');
    expect(stem('a/b')).toBe('a_b');
    expect(stem('a:b')).toBe('a_b');
    expect(stem('a*b')).toBe('a_b');
    expect(stem('a?b')).toBe('a_b');
    expect(stem('a"b')).toBe('a_b');
    expect(stem('a<b')).toBe('a_b');
    expect(stem('a>b')).toBe('a_b');
    expect(stem('a|b')).toBe('a_b');
  });

  it('연달아 있는 예약 문자는 합치지 않고 하나씩 바꾼다', () => {
    expect(stem('a//b')).toBe('a__b');
    expect(stem('C:\\x')).toBe('C__x');
    expect(stem('\\/:*?"<>|')).toBe('_________');
  });

  it('예약 문자를 바꾼 _는 앞뒤 정리에서 지우지 않는다', () => {
    expect(stem('/hero/')).toBe('_hero_');
    expect(stem(' ./x. ')).toBe('_x');
  });

  it('예약 문자가 아닌 문자(_, -, @, ~, 안쪽 ., 한글, 이모지)는 그대로 둔다', () => {
    expect(stem('hero_run-1@2x~v1.2')).toBe('hero_run-1@2x~v1.2');
    expect(stem('달리기🏃캐릭터')).toBe('달리기🏃캐릭터');
  });
});

describe('fileNameApi.stem 앞뒤 정리와 기본 이름', () => {
  it("stem('')·stem('  ')·stem('...')은 'sprite', stem('.hero.')은 'hero', stem('  달리기 1  ')은 '달리기 1'이다", () => {
    expect(stem('')).toBe('sprite');
    expect(stem('  ')).toBe('sprite');
    expect(stem('...')).toBe('sprite');
    expect(stem('.hero.')).toBe('hero');
    expect(stem('  달리기 1  ')).toBe('달리기 1');
  });

  it('앞뒤의 공백과 .이 섞여 있어도 모두 지우고, 안쪽 공백과 .은 남긴다', () => {
    expect(stem(' . .a . b. . ')).toBe('a . b');
    expect(stem('..hero..png..')).toBe('hero..png');
  });

  it('앞뒤의 유니코드 공백(줄 바꿈 없는 공백 U+00A0, 전각 공백 U+3000)도 지운다', () => {
    expect(stem('\u00a0hero\u3000')).toBe('hero');
    expect(stem('\u3000\u00a0')).toBe('sprite');
  });

  it('예약 문자만 있는 이름은 _로 바뀌어 기본 이름이 되지 않는다', () => {
    expect(stem('/')).toBe('_');
    expect(stem('. : .')).toBe('_');
  });
});

describe('fileNameApi.stem 제어 문자', () => {
  it("탭·줄바꿈·U+007F가 든 이름 stem('a\\tb\\nc\\u007fd')는 'a_b_c_d'다", () => {
    expect(stem('a\tb\nc\u007fd')).toBe('a_b_c_d');
  });

  it('제어 문자 범위의 양 끝 U+0000·U+001F는 _가 되고, 바로 바깥의 U+0020(공백)·U+007E(~)는 그대로다', () => {
    expect(stem('a\u0000b')).toBe('a_b');
    expect(stem('a\u001fb')).toBe('a_b');
    expect(stem('a\u0020b')).toBe('a b');
    expect(stem('a\u007eb')).toBe('a~b');
  });

  it('앞뒤 제어 문자는 공백보다 먼저 _로 바뀌므로 지워지지 않는다', () => {
    expect(stem('\thero\n')).toBe('_hero_');
    expect(stem('\r\n')).toBe('__');
  });
});

describe('fileNameApi.stem 성질', () => {
  it('결과에 다시 stem을 적용해도 같다', () => {
    const names = ['hero/run:1', '  달리기 1  ', '.hero.', '', 'a\tb', ' ./x. ', 'sprite'];
    for (const name of names) {
      const once = stem(name);
      expect(stem(once)).toBe(once);
    }
  });

  it('거를 문자가 없는 이름은 바꾸지 않는다', () => {
    expect(stem('hero')).toBe('hero');
    expect(stem('달리기 캐릭터')).toBe('달리기 캐릭터');
    expect(stem('sprite')).toBe('sprite');
  });
});

describe('fileNameApi 모듈 경계', () => {
  it('src/io/filename.ts는 document·window를 참조하지 않는다', () => {
    const source = readFileSync(new URL('./filename.ts', import.meta.url), 'utf8');
    // 주석을 뺀 코드에서 식별자로 쓰였는지 본다
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/\bdocument\b/);
    expect(code).not.toMatch(/\bwindow\b/);
    expect(code).not.toMatch(/\bglobalThis\b/);
  });
});
