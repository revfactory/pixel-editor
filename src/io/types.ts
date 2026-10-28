// io 계약 파일: PNG, base64, 내보내기(PNG·스프라이트 시트·JSON), 프로젝트 파일, 팔레트 파일.
// 설계 담당(editor-architect)만 고친다. 타입·인터페이스·상수만 둔다.
// io 구현 파일은 DOM·window·캔버스를 쓰지 않는다(Node의 Vitest로 검사한다).
//
// 내보내기 규칙:
//   src/io/png.ts           → export const pngApi: PngApi
//   src/io/base64.ts        → export const base64Api: Base64Api
//   src/io/export.ts        → export const exportApi: ExportApi
//   src/io/project.ts       → export const projectApi: ProjectApi
//   src/io/palette-files.ts → export const paletteFilesApi: PaletteFilesApi
//   src/io/filename.ts      → export const fileNameApi: FileNameApi
import type { HexColor, PaletteFormat, PixelBuffer, PixelDocument, RGBA, TagDirection } from '../core/types';

/**
 * 파일 이름 줄기에서 '_'로 바꾸는 문자. 이 문자들과 제어 문자(U+0000~U+001F, U+007F)가 대상이다.
 * 브라우저는 내려받을 때 이런 문자를 다른 문자로 바꾸므로, 그대로 두면 저장된 PNG 이름과 시트 JSON의 meta.image가 달라진다
 */
export const FILE_NAME_UNSAFE_CHARS = '\\/:*?"<>|';

/** src/io/filename.ts — 내보내기·저장 파일 이름의 공통 규칙 */
export interface FileNameApi {
  /**
   * 문서 이름으로 파일 이름 줄기를 만든다. 순서: FILE_NAME_UNSAFE_CHARS의 문자와 제어 문자를 하나씩 '_'로 바꾼다 →
   * 앞뒤의 공백 문자와 '.'을 모두 지운다 → 빈 문자열이면 DEFAULT_DOC_NAME('sprite').
   * 예: 'hero/run:1' → 'hero_run_1', '  ' → 'sprite', '.hero.' → 'hero', '달리기 1' → '달리기 1'(안쪽 공백은 그대로).
   * PNG·시트 PNG·시트 JSON·시트 JSON의 meta.image와 frames[].filename·프로젝트 파일·팔레트 파일 이름이 모두 이 값을 쓴다.
   * 문서 이름(doc.name) 자체는 바꾸지 않는다(화면 표시는 원래 이름)
   */
  stem(name: string): string;
}

/** 브라우저 내려받기나 디버그 훅 반환에 쓰는 파일 한 개 */
export interface ExportedFile {
  readonly filename: string;
  /** 'image/png', 'application/json', 'text/plain' */
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** src/io/png.ts */
export interface PngApi {
  /** 8비트 RGBA(색 형식 6) PNG. 청크는 IHDR, IDAT, IEND만 쓴다(gAMA·sRGB·iCCP·cHRM 금지). fast-png 사용 */
  encode(buf: PixelBuffer): Uint8Array;
  /**
   * 모든 색 형식(회색, RGB, 인덱스, 알파 포함, 16비트)을 8비트 RGBA로 바꾼다. RGB만 있으면 알파 255. 잘못된 PNG면 Error.
   * 예외: 비트 깊이 8 미만(1·2·4비트)의 Adam7 인터레이스 PNG는 Error다(fast-png 8이 틀린 화소로 펼치기 때문이다).
   * MVP의 decode 입력은 encode가 만든 셀 PNG뿐이다
   */
  decode(bytes: Uint8Array): PixelBuffer;
}

/** src/io/base64.ts — 표준 알파벳, '=' 채움. btoa·Buffer에 기대지 않는 순수 구현 */
export interface Base64Api {
  encode(bytes: Uint8Array): string;
  /** 공백·줄바꿈은 무시한다. 알파벳 밖 문자나 잘못된 길이면 Error */
  decode(text: string): Uint8Array;
}

/** PNG 내보내기 배율 선택지. 내보내기 함수는 1 이상의 모든 정수를 받는다 */
export const EXPORT_SCALES: readonly number[] = [1, 2, 4, 8];

export interface PngExportOptions {
  /** 1 이상의 정수 */
  readonly scale: number;
  readonly frameIndex: number;
}

export type SpriteSheetLayout = { readonly kind: 'horizontal' } | { readonly kind: 'grid'; readonly columns: number };

export interface SpriteSheetOptions {
  /** 1 이상의 정수 */
  readonly scale: number;
  readonly layout: SpriteSheetLayout;
  /** 프레임 사이 간격(내보낸 PNG의 화소 단위, 0 이상의 정수). 가장자리에는 넣지 않는다 */
  readonly padding: number;
}

/** Aseprite 배열 형식 시트 JSON(Phaser load.aseprite, TexturePacker 형식 플러그인이 읽는다) */
export interface SheetFrameJson {
  readonly filename: string;
  readonly frame: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly rotated: false;
  readonly trimmed: false;
  readonly spriteSourceSize: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly sourceSize: { readonly w: number; readonly h: number };
  readonly duration: number;
}

export interface SheetTagJson {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly direction: TagDirection;
}

export interface SheetLayerJson {
  readonly name: string;
  /** 0~255 정수(레이어 불투명도 × 255 반올림) */
  readonly opacity: number;
  readonly blendMode: 'normal';
}

export interface AsepriteSheetJson {
  readonly frames: readonly SheetFrameJson[];
  readonly meta: {
    readonly app: 'pixel-editor';
    readonly version: '1';
    /** 같이 내보낸 PNG 파일 이름 */
    readonly image: string;
    readonly format: 'RGBA8888';
    /** PNG 실제 크기와 같다 */
    readonly size: { readonly w: number; readonly h: number };
    /** 배율 문자열, 예: "2" */
    readonly scale: string;
    readonly frameTags: readonly SheetTagJson[];
    readonly layers: readonly SheetLayerJson[];
  };
}

export interface SpriteSheetLayoutResult {
  /** 프레임별 왼쪽 위 좌표(배율·간격 적용 후) */
  readonly positions: readonly { readonly x: number; readonly y: number }[];
  readonly width: number;
  readonly height: number;
}

/** 스프라이트 시트(용어표의 `SpriteSheet`): 프레임을 한 장에 배치한 PNG와 좌표 JSON */
export interface SpriteSheet {
  readonly png: ExportedFile;
  readonly json: ExportedFile;
  readonly data: AsepriteSheetJson;
}

/**
 * src/io/export.ts — 프레임은 보이는 레이어 합성 결과(compositeApi), 확대는 bufferApi.scaleNearest.
 * 아래 `{줄기}`는 fileNameApi.stem(doc.name)이다
 */
export interface ExportApi {
  /** 파일 이름 `{줄기}.png`, 배율이 1이 아니면 `{줄기}@{배율}x.png`. 배율이 1 이상 정수가 아니면 RangeError */
  png(doc: PixelDocument, opts: PngExportOptions): ExportedFile;
  /**
   * PNG `{줄기}-sheet.png`(배율이 1이 아니면 `{줄기}-sheet@{배율}x.png`)와 같은 이름의 `.json`. meta.image는 PNG 파일 이름과 같다.
   * JSON 프레임 filename은 `{줄기} {i}.png`(i는 0부터 센 프레임 인덱스, Aseprite 기본 형식), frame 좌표는 PNG 안 좌표(배율 적용),
   * duration은 프레임 시간. JSON 바이트는 JSON.stringify(data, null, 2)의 UTF-8
   */
  sheet(doc: PixelDocument, opts: SpriteSheetOptions): SpriteSheet;
  /**
   * 배치 계산. horizontal: 한 줄. grid: columns를 1~frameCount로 자르고 행 우선.
   * 크기 = 열수×fw×s + (열수-1)×padding, 행수×fh×s + (행수-1)×padding
   */
  sheetLayout(frameCount: number, frameW: number, frameH: number, opts: SpriteSheetOptions): SpriteSheetLayoutResult;
}

export const PROJECT_FORMAT_ID = 'pixel-editor-project';
export const PROJECT_VERSION = 1;
export const PROJECT_EXTENSION = '.pxe.json';

/** 프로젝트 파일(.pxe.json) 버전 1 */
export interface ProjectFileV1 {
  readonly format: typeof PROJECT_FORMAT_ID;
  readonly version: 1;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  /** colorApi.toHex 형식 */
  readonly palette: readonly HexColor[];
  /** 아래(0)부터 */
  readonly layers: readonly { readonly id: string; readonly name: string; readonly visible: boolean; readonly opacity: number }[];
  readonly frames: readonly { readonly id: string; readonly duration: number }[];
  readonly tags: readonly SheetTagJson[];
  /** 빈 셀(모든 알파 0)은 넣지 않는다. frame은 프레임 인덱스, png는 셀 PNG의 base64 */
  readonly cels: readonly { readonly layer: string; readonly frame: number; readonly png: string }[];
}

export type ProjectParseResult =
  | { readonly ok: true; readonly doc: PixelDocument }
  | { readonly ok: false; readonly error: string };

/** src/io/project.ts */
export interface ProjectApi {
  /** ProjectFileV1을 JSON.stringify한 문자열 */
  serialize(doc: PixelDocument): string;
  /**
   * JSON이 아니거나 format이 다르거나 version이 PROJECT_VERSION보다 크거나 필드가 잘못되면 ok=false와 한국어 오류.
   * version 오류 문구에는 파일의 version 값을 넣는다. 셀 PNG 크기가 문서 크기와 다르면 오류.
   * 성공하면 documentApi.validate가 []인 문서
   */
  parse(text: string): ProjectParseResult;
  /** `{줄기}.pxe.json`. 줄기는 fileNameApi.stem(doc.name) */
  filename(doc: PixelDocument): string;
}

export interface PaletteParseResult {
  /** 중복을 뺀 색(처음 나온 것만), 파일 순서 유지. 알파는 255 */
  readonly colors: RGBA[];
  /** 건너뛴 중복 색 수 */
  readonly skippedDuplicates: number;
  /** 색으로 읽지 못한 줄 수(빈 줄·주석·머리글 제외) */
  readonly invalidLines: number;
  /** 파일 전체를 읽을 수 없을 때(예: .gpl 머리글 없음) 한국어 오류. 이때 colors는 [] */
  readonly error?: string;
}

/** src/io/palette-files.ts */
export interface PaletteFilesApi {
  /**
   * hex: 한 줄에 rrggbb(앞의 '#' 허용, 대소문자 무관, 앞뒤 공백 무시, 빈 줄 무시).
   * gpl: 첫 줄 'GIMP Palette', 'Name:'·'Columns:' 줄과 '#' 주석 무시, 색 줄은 'R G B [이름]'(0~255 정수)
   */
  parse(text: string, format: PaletteFormat): PaletteParseResult;
  /**
   * hex: 소문자 rrggbb 줄 + 끝 줄바꿈. gpl: 'GIMP Palette\nName: {name}\nColumns: 8\n#\n' + 'R G B\t#rrggbb' 줄.
   * 알파는 버린다(RGB만 쓴다)
   */
  format(colors: readonly RGBA[], format: PaletteFormat, name: string): string;
  /** 확장자로 판단(.hex, .gpl, 대소문자 무관). 모르면 null */
  detectFormat(filename: string): PaletteFormat | null;
}
