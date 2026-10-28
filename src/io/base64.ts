// base64(RFC 4648 표준 알파벳, '=' 채움). btoa·atob·Buffer를 쓰지 않는다.
// Buffer는 브라우저에 없고 btoa·atob은 바이트를 Latin-1 문자열로 바꿔야 쓸 수 있다.
// 브라우저와 Node(Vitest)에서 같은 코드로 같은 결과를 내도록 직접 구현한다.
import type { Base64Api } from './types';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const PAD = 61; // '='

/** 알파벳 문자 코드 → 6비트 값. 알파벳 밖은 -1 */
const DECODE_TABLE: Int16Array = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) table[ALPHABET.charCodeAt(i)] = i;
  return table;
})();

const ALPHABET_CODES: Uint8Array = Uint8Array.from(ALPHABET, (ch) => ch.charCodeAt(0));

/** 공백·탭·줄바꿈(\n, \r)·서식 이송·세로 탭 */
function isWhitespace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

/** 문자 코드 배열을 문자열로 바꾼다. 인자 개수 한도를 넘지 않게 나눠서 붙인다 */
function codesToString(codes: Uint8Array): string {
  const STEP = 0x2000;
  let out = '';
  for (let i = 0; i < codes.length; i += STEP) {
    out += String.fromCharCode(...codes.subarray(i, i + STEP));
  }
  return out;
}

function encode(bytes: Uint8Array): string {
  const len = bytes.length;
  const codes = new Uint8Array(Math.ceil(len / 3) * 4);
  const full = len - (len % 3);
  let o = 0;
  for (let i = 0; i < full; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    codes[o++] = ALPHABET_CODES[n >>> 18];
    codes[o++] = ALPHABET_CODES[(n >>> 12) & 63];
    codes[o++] = ALPHABET_CODES[(n >>> 6) & 63];
    codes[o++] = ALPHABET_CODES[n & 63];
  }
  const rest = len - full;
  if (rest === 1) {
    const n = bytes[full] << 16;
    codes[o++] = ALPHABET_CODES[n >>> 18];
    codes[o++] = ALPHABET_CODES[(n >>> 12) & 63];
    codes[o++] = PAD;
    codes[o++] = PAD;
  } else if (rest === 2) {
    const n = (bytes[full] << 16) | (bytes[full + 1] << 8);
    codes[o++] = ALPHABET_CODES[n >>> 18];
    codes[o++] = ALPHABET_CODES[(n >>> 12) & 63];
    codes[o++] = ALPHABET_CODES[(n >>> 6) & 63];
    codes[o++] = PAD;
  }
  return codesToString(codes);
}

function decode(text: string): Uint8Array {
  // 1) 공백을 건너뛰며 6비트 값을 모은다. '='는 끝에만 올 수 있다
  const values = new Uint8Array(text.length);
  let n = 0;
  let pad = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isWhitespace(code)) continue;
    if (code === PAD) {
      pad++;
      continue;
    }
    if (pad > 0) throw new Error(`base64를 읽을 수 없습니다: '=' 뒤에 문자 '${text[i]}'가 있습니다(위치 ${i})`);
    const v = code < 128 ? DECODE_TABLE[code] : -1;
    if (v < 0) throw new Error(`base64를 읽을 수 없습니다: 알파벳 밖 문자 '${text[i]}'(위치 ${i})`);
    values[n++] = v;
  }
  // 2) 채움 포함 길이는 4의 배수이고 '='는 2개까지다. 이 두 조건이면 남는 값 개수는 0·2·3 중 하나다
  if (pad > 2 || (n + pad) % 4 !== 0) {
    throw new Error(`base64를 읽을 수 없습니다: 길이 ${n + pad}(채움 ${pad}개)가 맞지 않습니다`);
  }
  const rest = n % 4;
  const out = new Uint8Array((n * 3) >> 2);
  let o = 0;
  let i = 0;
  for (; i + 4 <= n; i += 4) {
    const v = (values[i] << 18) | (values[i + 1] << 12) | (values[i + 2] << 6) | values[i + 3];
    out[o++] = v >>> 16;
    out[o++] = (v >>> 8) & 255;
    out[o++] = v & 255;
  }
  if (rest === 2) {
    const v = (values[i] << 18) | (values[i + 1] << 12);
    out[o++] = v >>> 16;
  } else if (rest === 3) {
    const v = (values[i] << 18) | (values[i + 1] << 12) | (values[i + 2] << 6);
    out[o++] = v >>> 16;
    out[o++] = (v >>> 8) & 255;
  }
  return out;
}

export const base64Api: Base64Api = { encode, decode };
