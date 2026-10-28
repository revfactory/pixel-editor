// 내보내기·저장 파일 이름의 공통 줄기 규칙(fix-io-filenames). DOM을 쓰지 않는다.
// 브라우저는 내려받을 때 '/'·':' 같은 문자를 다른 문자로 바꾼다. 이름을 미리 거르지 않으면
// 실제로 저장된 PNG 이름과 시트 JSON의 meta.image가 달라져 meta.image로 이미지를 찾는 엔진 로더가 실패한다.
import { DEFAULT_DOC_NAME } from '../core/types';
import { FILE_NAME_UNSAFE_CHARS } from './types';
import type { FileNameApi } from './types';

const REPLACEMENT = '_';

/** 계약의 예약 문자이거나 제어 문자(U+0000~U+001F, U+007F)인지 */
function isUnsafe(ch: string): boolean {
  if (FILE_NAME_UNSAFE_CHARS.includes(ch)) return true;
  const code = ch.codePointAt(0);
  return code !== undefined && (code <= 0x1f || code === 0x7f);
}

/** 앞뒤에서 지우는 문자. 끝의 '.'은 Windows가 저장할 때 떼어 내고, 앞의 '.'은 숨김 파일 이름이 된다 */
function isEdgeTrimmed(ch: string): boolean {
  return ch === '.' || /^\s$/u.test(ch);
}

function stem(name: string): string {
  // 코드 포인트 단위로 돈다. 한글·이모지 같은 문자를 반으로 자르지 않기 위해서다
  const chars = Array.from(name, (ch) => (isUnsafe(ch) ? REPLACEMENT : ch));
  // 정규식 [\s.]+$는 안쪽 공백이 긴 이름에서 시간이 제곱으로 늘어나므로 양 끝에서 색인을 옮긴다
  let start = 0;
  let end = chars.length;
  while (start < end && isEdgeTrimmed(chars[start])) start++;
  while (end > start && isEdgeTrimmed(chars[end - 1])) end--;
  const result = chars.slice(start, end).join('');
  return result === '' ? DEFAULT_DOC_NAME : result;
}

export const fileNameApi: FileNameApi = { stem };
