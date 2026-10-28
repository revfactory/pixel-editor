import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { base64Api } from './base64';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** 0~255를 한 번씩 담은 배열 */
function allBytes(): Uint8Array {
  const a = new Uint8Array(256);
  for (let i = 0; i < 256; i++) a[i] = i;
  return a;
}

/** 고정 씨앗 선형 합동 생성기로 만든 긴 배열(문자열을 여러 조각으로 나눠 붙이는 경로까지 지나가게 한다) */
function pseudoRandomBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let s = seed >>> 0;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

const SHORT_ARRAYS: readonly Uint8Array[] = [
  new Uint8Array([]),
  new Uint8Array([0]),
  new Uint8Array([255, 1]),
  new Uint8Array([0, 128, 255]),
  new Uint8Array([1, 2, 3, 4]),
];

describe('base64Api.encode', () => {
  it('base64Api.encode 결과가 0~255 모든 바이트 배열과 길이 0·1·2·3·4 배열에서 Node Buffer의 base64 결과와 같다', () => {
    const all = allBytes();
    expect(base64Api.encode(all)).toBe(Buffer.from(all).toString('base64'));
    for (const arr of SHORT_ARRAYS) {
      expect(base64Api.encode(arr)).toBe(Buffer.from(arr).toString('base64'));
    }
  });

  it('길이 0·1·2·3·4 배열의 결과를 직접 적은 값과 비교한다(채움 문자 개수 확인)', () => {
    expect(base64Api.encode(new Uint8Array([]))).toBe('');
    expect(base64Api.encode(new Uint8Array([0]))).toBe('AA==');
    expect(base64Api.encode(new Uint8Array([255, 1]))).toBe('/wE=');
    expect(base64Api.encode(new Uint8Array([0, 128, 255]))).toBe('AID/');
    expect(base64Api.encode(new Uint8Array([1, 2, 3, 4]))).toBe('AQIDBA==');
  });

  it('RFC 4648 10절 시험 값과 같다', () => {
    expect(base64Api.encode(utf8(''))).toBe('');
    expect(base64Api.encode(utf8('f'))).toBe('Zg==');
    expect(base64Api.encode(utf8('fo'))).toBe('Zm8=');
    expect(base64Api.encode(utf8('foo'))).toBe('Zm9v');
    expect(base64Api.encode(utf8('foob'))).toBe('Zm9vYg==');
    expect(base64Api.encode(utf8('fooba'))).toBe('Zm9vYmE=');
    expect(base64Api.encode(utf8('foobar'))).toBe('Zm9vYmFy');
  });

  it("표준 알파벳의 '+'와 '/'를 쓴다(URL용 '-'·'_'가 아니다)", () => {
    expect(base64Api.encode(new Uint8Array([0xfb, 0xef, 0xbe]))).toBe('++++');
    expect(base64Api.encode(new Uint8Array([0xff, 0xfe, 0xfd]))).toBe('//79');
  });

  it('3만 바이트 배열도 Node Buffer 결과와 같다', () => {
    const big = pseudoRandomBytes(30000, 7);
    expect(base64Api.encode(big)).toBe(Buffer.from(big).toString('base64'));
  });

  it('100만 바이트 배열(512×512 셀 PNG보다 큰 크기)도 호출 스택 한도에 걸리지 않고 Node Buffer 결과와 같다', () => {
    const huge = pseudoRandomBytes(1_000_000, 5);
    const text = base64Api.encode(huge);
    expect(text.length).toBe(1_333_336);
    expect(text).toBe(Buffer.from(huge).toString('base64'));
    expect(base64Api.decode(text).length).toBe(1_000_000);
  });

  it('다른 배열 일부를 가리키는 보기(subarray)는 보기 범위만 인코딩한다', () => {
    const backing = new Uint8Array([9, 9, 102, 111, 111, 9]);
    expect(base64Api.encode(backing.subarray(2, 5))).toBe('Zm9v');
  });
});

describe('base64Api.decode', () => {
  it("decode(encode(x))는 x와 같고, 알파벳 밖 문자('*')가 있으면 Error를 던진다", () => {
    const samples: Uint8Array[] = [allBytes(), ...SHORT_ARRAYS, pseudoRandomBytes(30001, 11), pseudoRandomBytes(30002, 13)];
    for (const x of samples) {
      const back = base64Api.decode(base64Api.encode(x));
      expect(back).toBeInstanceOf(Uint8Array);
      expect(Array.from(back)).toEqual(Array.from(x));
    }
    expect(() => base64Api.decode('Zm9*')).toThrow(Error);
    expect(() => base64Api.decode('*m9v')).toThrow(Error);
    expect(() => base64Api.decode('Zm9vYg=*')).toThrow(Error);
  });

  it('RFC 4648 시험 값을 원래 바이트로 되돌린다', () => {
    expect(Array.from(base64Api.decode(''))).toEqual([]);
    expect(Array.from(base64Api.decode('Zg=='))).toEqual([102]);
    expect(Array.from(base64Api.decode('Zm8='))).toEqual([102, 111]);
    expect(Array.from(base64Api.decode('Zm9v'))).toEqual([102, 111, 111]);
    expect(Array.from(base64Api.decode('Zm9vYmFy'))).toEqual([102, 111, 111, 98, 97, 114]);
    expect(Array.from(base64Api.decode('//79'))).toEqual([0xff, 0xfe, 0xfd]);
    expect(Array.from(base64Api.decode('++++'))).toEqual([0xfb, 0xef, 0xbe]);
  });

  it('공백·탭·줄바꿈은 무시한다', () => {
    expect(Array.from(base64Api.decode('Zm9v\nYmFy\r\n'))).toEqual([102, 111, 111, 98, 97, 114]);
    expect(Array.from(base64Api.decode('  Zm 9v\tYg =\n=  '))).toEqual([102, 111, 111, 98]);
    // 76자마다 줄을 바꾼 MIME 형식
    const big = pseudoRandomBytes(500, 3);
    const wrapped = (Buffer.from(big).toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');
    expect(Array.from(base64Api.decode(wrapped))).toEqual(Array.from(big));
  });

  it("URL용 문자('-', '_'), 한글, 마침표처럼 알파벳 밖 문자가 있으면 Error를 던진다", () => {
    expect(() => base64Api.decode('Zm9-')).toThrow(Error);
    expect(() => base64Api.decode('Zm9_')).toThrow(Error);
    expect(() => base64Api.decode('Zm9가')).toThrow(Error);
    expect(() => base64Api.decode('Zm9.')).toThrow(Error);
  });

  it('잘못된 길이면 Error를 던진다', () => {
    expect(() => base64Api.decode('Z')).toThrow(Error);
    expect(() => base64Api.decode('Zm9vY')).toThrow(Error);
    // 채움 없는 입력도 길이가 4의 배수가 아니므로 거절한다
    expect(() => base64Api.decode('Zg')).toThrow(Error);
    expect(() => base64Api.decode('Zm8')).toThrow(Error);
    // '='가 3개 이상
    expect(() => base64Api.decode('Z===')).toThrow(Error);
    expect(() => base64Api.decode('====')).toThrow(Error);
    // 채움 개수가 남은 값 개수와 맞지 않음
    expect(() => base64Api.decode('Zm9v=')).toThrow(Error);
  });

  it("'='가 끝이 아닌 곳에 있으면 Error를 던진다", () => {
    expect(() => base64Api.decode('Zg==Zg==')).toThrow(Error);
    expect(() => base64Api.decode('Zm=v')).toThrow(Error);
  });

  it('Node Buffer가 만든 base64를 읽으면 같은 바이트가 나온다', () => {
    const src = pseudoRandomBytes(1000, 99);
    const text = Buffer.from(src).toString('base64');
    expect(Array.from(base64Api.decode(text))).toEqual(Array.from(src));
  });
});
