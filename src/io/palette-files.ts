// 팔레트 파일(.hex, .gpl) 읽기·쓰기(io-project-palette). DOM을 쓰지 않는다.
// 두 형식 모두 RGB만 담으므로 저장할 때 알파를 버리고, 읽은 색의 알파는 255다.
import { colorApi } from '../core/color';
import type { PaletteFormat, RGBA } from '../core/types';
import type { PaletteFilesApi, PaletteParseResult } from './types';

const GPL_HEADER = 'GIMP Palette';
const GPL_COLUMNS = 8;
/** Lospec 형식 한 줄. 계약은 rrggbb만 받으므로 3자리·8자리 색은 읽지 않는다 */
const HEX_LINE = /^#?([0-9a-fA-F]{6})$/;
/** GIMP가 머리글 다음에 적는 속성 줄 */
const GPL_META_LINE = /^(Name|Columns)\s*:/;
const GPL_CHANNEL = /^\d{1,3}$/;

/** 윈도 줄바꿈(\r\n)과 UTF-8 BOM이 붙은 파일도 같은 결과가 나오게 줄을 나눈다 */
function splitLines(text: string): string[] {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return body.split(/\r\n|\r|\n/);
}

/** 읽은 색을 모으며 중복을 센다. 팔레트 색 비교는 RGB 세 값이 모두 같은지로 한다(알파는 항상 255) */
class ColorCollector {
  readonly colors: RGBA[] = [];
  private readonly seen = new Set<number>();
  skippedDuplicates = 0;
  invalidLines = 0;

  add(c: RGBA): void {
    const key = (c.r << 16) | (c.g << 8) | c.b;
    if (this.seen.has(key)) {
      this.skippedDuplicates++;
      return;
    }
    this.seen.add(key);
    this.colors.push({ r: c.r, g: c.g, b: c.b, a: 255 });
  }

  result(): PaletteParseResult {
    // 색이 하나도 없는 파일을 적용하면 팔레트가 비어 버리므로 오류로 알려 호출한 쪽이 적용하지 않게 한다
    if (this.colors.length === 0) {
      const error =
        this.invalidLines > 0
          ? `팔레트 파일에서 색을 하나도 읽지 못했습니다(읽지 못한 줄 ${this.invalidLines}개).`
          : '팔레트 파일에 색이 없습니다.';
      return { colors: [], skippedDuplicates: 0, invalidLines: this.invalidLines, error };
    }
    return { colors: this.colors, skippedDuplicates: this.skippedDuplicates, invalidLines: this.invalidLines };
  }
}

function parseHexText(lines: readonly string[]): PaletteParseResult {
  const out = new ColorCollector();
  for (const line of lines) {
    const s = line.trim();
    if (s === '') continue;
    const m = HEX_LINE.exec(s);
    // 해석은 colorApi.parseHex에 맡겨 색 문자열 규칙을 한 곳에만 둔다
    const c = m === null ? null : colorApi.parseHex(`#${m[1]}`);
    if (c === null) out.invalidLines++;
    else out.add(c);
  }
  return out.result();
}

function readChannel(token: string): number | null {
  if (!GPL_CHANNEL.test(token)) return null;
  const v = Number(token);
  return v <= 255 ? v : null;
}

function parseGplText(lines: readonly string[]): PaletteParseResult {
  if (lines[0].trim() !== GPL_HEADER) {
    return {
      colors: [],
      skippedDuplicates: 0,
      invalidLines: 0,
      error: `GIMP 팔레트(.gpl) 파일이 아닙니다. 첫 줄이 '${GPL_HEADER}'여야 합니다.`,
    };
  }
  const out = new ColorCollector();
  for (const line of lines.slice(1)) {
    const s = line.trim();
    if (s === '' || s.startsWith('#') || GPL_META_LINE.test(s)) continue;
    // 'R G B 이름': 이름에는 공백이 들어갈 수 있으므로 앞 세 칸만 색으로 읽는다
    const tokens = s.split(/\s+/);
    const r = tokens.length >= 3 ? readChannel(tokens[0]) : null;
    const g = tokens.length >= 3 ? readChannel(tokens[1]) : null;
    const b = tokens.length >= 3 ? readChannel(tokens[2]) : null;
    if (r === null || g === null || b === null) out.invalidLines++;
    else out.add({ r, g, b, a: 255 });
  }
  return out.result();
}

function parse(text: string, format: PaletteFormat): PaletteParseResult {
  const lines = splitLines(text);
  return format === 'hex' ? parseHexText(lines) : parseGplText(lines);
}

/** 계약 밖 값(소수·범위 밖)이 들어와도 toHex와 같은 0~255 정수로 맞춘다 */
function channel(v: number): number {
  return Number.isFinite(v) ? Math.min(255, Math.max(0, Math.round(v))) : 0;
}

/** 알파를 버린 '#rrggbb' */
function rgbHex(c: RGBA): string {
  return colorApi.toHex({ r: c.r, g: c.g, b: c.b, a: 255 });
}

function format(colors: readonly RGBA[], fmt: PaletteFormat, name: string): string {
  if (fmt === 'hex') return colors.map((c) => `${rgbHex(c).slice(1)}\n`).join('');
  // 이름에 줄바꿈이 있으면 머리글이 깨지므로 한 줄로 만든다
  const safeName = name.replace(/[\r\n]+/g, ' ').trim();
  const header = `${GPL_HEADER}\nName: ${safeName}\nColumns: ${GPL_COLUMNS}\n#\n`;
  return header + colors.map((c) => `${channel(c.r)} ${channel(c.g)} ${channel(c.b)}\t${rgbHex(c)}\n`).join('');
}

function detectFormat(filename: string): PaletteFormat | null {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.hex')) return 'hex';
  if (lower.endsWith('.gpl')) return 'gpl';
  return null;
}

export const paletteFilesApi: PaletteFilesApi = { parse, format, detectFormat };
