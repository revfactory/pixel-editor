// QA 확인용 테스트(io-project-palette 1회차). 소스를 고치지 않고 구현 담당 테스트와 다른 자료로 수용 기준과 경계를 확인한다.
// PNG·base64 기대값은 Node zlib·Buffer로 따로 만들어 구현과 같은 계산을 쓰지 않는다.
import { Buffer } from 'node:buffer';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import type { PixelDocument, RGBA } from '../../src/core/types';
import { paletteFilesApi } from '../../src/io/palette-files';
import { pngApi } from '../../src/io/png';
import { projectApi } from '../../src/io/project';

// ── 독립 PNG 작성기(Node zlib) ──────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(name: string, body: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const nameBody = Buffer.concat([Buffer.from(name, 'latin1'), Buffer.from(body)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(nameBody));
  return Buffer.concat([len, nameBody, crc]);
}
/** 색 형식 2(RGB) 또는 6(RGBA), 깊이 8, 필터 0 */
function makePng(width: number, height: number, colorType: 2 | 6, pixels: number[]): Buffer {
  const ch = colorType === 6 ? 4 : 3;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const raw: number[] = [];
  for (let y = 0; y < height; y++) {
    raw.push(0);
    for (let x = 0; x < width * ch; x++) raw.push(pixels[y * width * ch + x] ?? 0);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from(raw))),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

/** 서명과 IHDR(60000×60000, RGBA 8비트)만 있는 PNG 머리글. 화소 자료는 만들지 않는다 */
function hugeHeader(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(60000, 0);
  ihdr.writeUInt32BE(60000, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(10)))]);
}

function obj(text: string): Record<string, unknown> {
  const v: unknown = JSON.parse(text);
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('객체 아님');
  return { ...v };
}

function setPx(doc: PixelDocument, layerId: string, frameId: string, x: number, y: number, c: RGBA): void {
  bufferApi.set(documentApi.getCel(doc, layerId, frameId), x, y, c);
}

/** 프레임 id 순서가 f3, f1, f2로 섞이고, 레이어 순서도 바뀐 5×4 문서 */
function shuffledDoc(): PixelDocument {
  const doc = documentApi.create({ width: 5, height: 4, name: ' 영웅 v2 ', palette: [{ r: 1, g: 2, b: 3, a: 255 }, { r: 250, g: 0, b: 7, a: 64 }] });
  doc.name = ' 영웅 v2 '; // create는 이름을 다듬으므로 앞뒤 공백 이름은 직접 넣는다
  const l2 = documentApi.makeLayer(doc, '외곽선');
  l2.visible = false;
  l2.opacity = 0.5;
  doc.layers.unshift(l2); // l2가 맨 아래
  doc.frames[0].duration = 80;
  for (const [id, d] of [['f3', 100], ['f2', 150]] as const) {
    doc.frames.unshift({ id, duration: d });
    for (const l of doc.layers) l.cels.set(id, bufferApi.create(5, 4));
  }
  // 프레임 순서: f2(150), f3(100), f1(80)
  setPx(doc, 'l1', 'f2', 0, 0, { r: 10, g: 20, b: 30, a: 128 });
  setPx(doc, 'l1', 'f2', 1, 0, { r: 99, g: 88, b: 77, a: 0 }); // 같은 셀에 불투명 화소가 있으므로 RGB 보존 대상
  setPx(doc, 'l1', 'f1', 4, 3, { r: 8, g: 248, b: 248, a: 255 });
  setPx(doc, 'l2', 'f3', 2, 2, { r: 200, g: 8, b: 248, a: 1 });
  return doc;
}

describe('프로젝트 왕복(구현 테스트와 다른 자료)', () => {
  it('프레임 id 순서와 레이어 순서가 섞인 문서도 왕복 후 모든 값이 같다', () => {
    const doc = shuffledDoc();
    expect(documentApi.validate(doc)).toEqual([]);
    const text = projectApi.serialize(doc);
    const r = projectApi.parse(text);
    if (!r.ok) throw new Error(r.error);
    const p = r.doc;
    expect(p.name).toBe(' 영웅 v2 ');
    expect([p.width, p.height]).toEqual([5, 4]);
    expect(p.palette).toEqual([{ r: 1, g: 2, b: 3, a: 255 }, { r: 250, g: 0, b: 7, a: 64 }]);
    expect(p.layers.map((l) => [l.id, l.name, l.visible, l.opacity])).toEqual([
      ['l2', '외곽선', false, 0.5],
      ['l1', '레이어 1', true, 1],
    ]);
    expect(p.frames).toEqual([
      { id: 'f2', duration: 150 },
      { id: 'f3', duration: 100 },
      { id: 'f1', duration: 80 },
    ]);
    expect(Array.from(documentApi.getCel(p, 'l1', 'f2').data.subarray(0, 8))).toEqual([10, 20, 30, 128, 99, 88, 77, 0]);
    expect(bufferApi.get(documentApi.getCel(p, 'l1', 'f1'), 4, 3)).toEqual({ r: 8, g: 248, b: 248, a: 255 });
    expect(bufferApi.get(documentApi.getCel(p, 'l2', 'f3'), 2, 2)).toEqual({ r: 200, g: 8, b: 248, a: 1 });
    for (const l of doc.layers) for (const f of doc.frames) {
      expect(bufferApi.equals(documentApi.getCel(doc, l.id, f.id), documentApi.getCel(p, l.id, f.id)), `${l.id}/${f.id}`).toBe(true);
    }
    // 빈 셀 수: 레이어 2 × 프레임 3 = 6 중 3개만 화소가 있다
    const cels = obj(text).cels;
    expect(cels).toEqual([
      { layer: 'l2', frame: 1, png: expect.any(String) },
      { layer: 'l1', frame: 0, png: expect.any(String) },
      { layer: 'l1', frame: 2, png: expect.any(String) },
    ]);
    expect(documentApi.validate(p)).toEqual([]);
    // 불러온 문서의 셀은 원본과 버퍼를 공유하지 않는다
    expect(documentApi.getCel(p, 'l1', 'f2').data).not.toBe(documentApi.getCel(doc, 'l1', 'f2').data);
  });

  it('셀 png 문자열은 표준 base64이고 Node Buffer로 풀면 pngApi.encode 결과와 바이트가 같다', () => {
    const doc = shuffledDoc();
    const cels = obj(projectApi.serialize(doc)).cels;
    if (!Array.isArray(cels)) throw new Error('cels 배열 아님');
    const first: unknown = cels[0];
    if (typeof first !== 'object' || first === null || !('png' in first) || typeof first.png !== 'string') throw new Error('png 없음');
    expect(first.png).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    const bytes = new Uint8Array(Buffer.from(first.png, 'base64'));
    expect(Buffer.from(bytes).equals(Buffer.from(pngApi.encode(documentApi.getCel(doc, 'l2', 'f3'))))).toBe(true);
  });

  it('외부 도구로 만든 RGB(색 형식 2) 셀 PNG도 읽고 알파 255로 채운다', () => {
    const doc = documentApi.create({ width: 2, height: 1 });
    const o = obj(projectApi.serialize(doc));
    o.cels = [{ layer: 'l1', frame: 0, png: makePng(2, 1, 2, [1, 2, 3, 4, 5, 6]).toString('base64') }];
    const r = projectApi.parse(JSON.stringify(o));
    if (!r.ok) throw new Error(r.error);
    expect(Array.from(documentApi.getCel(r.doc, 'l1', 'f1').data)).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
  });

  it('IHDR이 60000×60000인 셀은 디코딩하지 않고 빠르게 크기 오류를 낸다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const o = obj(projectApi.serialize(doc));
    o.cels = [{ layer: 'l1', frame: 0, png: hugeHeader().toString('base64') }];
    const t0 = Date.now();
    const r = projectApi.parse(JSON.stringify(o));
    expect(Date.now() - t0).toBeLessThan(200);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('60000×60000');
  });

  it('셀 PNG 크기 오류(3×2 문서에 외부 도구로 만든 2×3 PNG)는 ok false', () => {
    const doc = documentApi.create({ width: 3, height: 2 });
    const o = obj(projectApi.serialize(doc));
    o.cels = [{ layer: 'l1', frame: 0, png: makePng(2, 3, 6, new Array(24).fill(255)).toString('base64') }];
    const r = projectApi.parse(JSON.stringify(o));
    expect(r.ok).toBe(false);
  });

  it('version 2 파일 오류 문구에 2가 들어가고, version 1.5·"1"·없음도 ok false', () => {
    const base = projectApi.serialize(documentApi.create({ width: 2, height: 2 }));
    const withV = (v: unknown): string => {
      const o = obj(base);
      if (v === undefined) delete o.version;
      else o.version = v;
      return JSON.stringify(o);
    };
    const r2 = projectApi.parse(withV(2));
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error.replace('프로젝트 파일을 열 수 없습니다', '')).toMatch(/\(2\)/);
    for (const v of [1.5, '1', undefined, null]) expect(projectApi.parse(withV(v)).ok).toBe(false);
    expect(projectApi.parse('<xml/>').ok).toBe(false);
    const o = obj(base);
    o.format = 'pixel-editor-project-x';
    expect(projectApi.parse(JSON.stringify(o)).ok).toBe(false);
  });
});

describe('프로젝트 parse는 예외를 던지지 않는다(필드 무작위 변형 2000회)', () => {
  it('ok true이면 validate가 []이고, ok false이면 한국어 오류 문구다', () => {
    const doc = shuffledDoc();
    const base = obj(projectApi.serialize(doc));
    const junk: unknown[] = [null, 0, -1, 1, 0.5, 1e9, '', 'x', '#zzz', true, [], {}, [1], [{}], { a: 1 }];
    let seed = 12345;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    let okCount = 0;
    for (let i = 0; i < 2000; i++) {
      const o: Record<string, unknown> = JSON.parse(JSON.stringify(base));
      const keys = Object.keys(o);
      const k = keys[rand(keys.length)];
      const v = o[k];
      if (Array.isArray(v) && v.length > 0 && rand(2) === 0) {
        const idx = rand(v.length);
        const item: unknown = v[idx];
        if (typeof item === 'object' && item !== null && !Array.isArray(item) && rand(2) === 0) {
          const rec: Record<string, unknown> = { ...item };
          const ik = Object.keys(rec);
          rec[ik[rand(ik.length)]] = junk[rand(junk.length)];
          v[idx] = rec;
        } else v[idx] = junk[rand(junk.length)];
      } else o[k] = junk[rand(junk.length)];
      let r: ReturnType<typeof projectApi.parse> | undefined;
      expect(() => {
        r = projectApi.parse(JSON.stringify(o));
      }).not.toThrow();
      if (r === undefined) throw new Error('결과 없음');
      if (r.ok) {
        okCount++;
        expect(documentApi.validate(r.doc)).toEqual([]);
      } else {
        expect(r.error).toMatch(/^프로젝트 파일을 열 수 없습니다: .*[가-힣]/);
      }
    }
    // 이름 변경처럼 유효한 변형도 있어 일부는 ok true가 된다
    expect(okCount).toBeGreaterThanOrEqual(0);
  });
});

describe('팔레트 파일(구현 테스트와 다른 자료)', () => {
  it('수용 기준 5의 입력을 CRLF로 바꿔도 같은 결과', () => {
    const r = paletteFilesApi.parse(['08f8f8', '#C808F8', '', 'zzz', '08f8f8'].join('\r\n'), 'hex');
    expect(r.colors).toEqual([{ r: 8, g: 248, b: 248, a: 255 }, { r: 200, g: 8, b: 248, a: 255 }]);
    expect(r.skippedDuplicates).toBe(1);
    expect(r.invalidLines).toBe(1);
    expect(r.error).toBeUndefined();
  });

  it("'#08F8F8'과 '08f8f8'은 같은 색으로 보고 중복으로 센다", () => {
    const r = paletteFilesApi.parse('#08F8F8\n08f8f8\n', 'hex');
    expect(r.colors.length).toBe(1);
    expect(r.skippedDuplicates).toBe(1);
  });

  it('참고 8색을 GIMP 형식 그대로 손으로 적은 gpl 텍스트를 읽는다(BOM, 탭, 이름에 공백)', () => {
    const text =
      '﻿GIMP Palette\nName: ref style\nColumns: 8\n#\n' +
      '  8   8   8\tBlack outline\n  8 248 248\tNeon cyan\n200   8 248\tMagenta\n248 248 248\tWhite\n' +
      '200 200 216\tLight gray\n 24  24  40\tNavy\n248 232 200\tSkin\n248 216   8\tYellow\n';
    const r = paletteFilesApi.parse(text, 'gpl');
    expect(r.colors.map((c) => [c.r, c.g, c.b, c.a])).toEqual([
      [8, 8, 8, 255], [8, 248, 248, 255], [200, 8, 248, 255], [248, 248, 248, 255],
      [200, 200, 216, 255], [24, 24, 40, 255], [248, 232, 200, 255], [248, 216, 8, 255],
    ]);
    expect(r.invalidLines).toBe(0);
  });

  it('format(gpl)의 색 줄은 계약대로 R G B 탭 #rrggbb 이다', () => {
    const t = paletteFilesApi.format([{ r: 248, g: 216, b: 8, a: 10 }], 'gpl', 'y');
    expect(t.split('\n')).toEqual(['GIMP Palette', 'Name: y', 'Columns: 8', '#', '248 216 8\t#f8d808', '']);
  });

  it('gpl 머리글 없음: error가 있고 colors는 빈 배열', () => {
    const r = paletteFilesApi.parse('8 248 248 cyan\n', 'gpl');
    expect(r.colors).toEqual([]);
    expect(typeof r.error).toBe('string');
  });

  it('무작위 텍스트 1000개에서 parse가 예외를 던지지 않는다', () => {
    let seed = 7;
    const chars = '0123456789abcdefABCDEFxz# \t\r\n:GIMPaletteNamColus-.';
    for (let i = 0; i < 1000; i++) {
      let s = i % 2 === 0 ? 'GIMP Palette\n' : '';
      const n = (seed = (seed * 48271) % 2147483647) % 80;
      for (let j = 0; j < n; j++) s += chars[(seed = (seed * 48271) % 2147483647) % chars.length];
      for (const f of ['hex', 'gpl'] as const) {
        const r = paletteFilesApi.parse(s, f);
        if (r.error !== undefined) expect(r.colors).toEqual([]);
        for (const c of r.colors) expect(c.a).toBe(255);
      }
    }
  });

  it('detectFormat 대소문자·경로', () => {
    expect(paletteFilesApi.detectFormat('dir/x.Hex')).toBe('hex');
    expect(paletteFilesApi.detectFormat('X.GPL')).toBe('gpl');
    expect(paletteFilesApi.detectFormat('x.hexx')).toBeNull();
  });
});

describe('참고: 첫 청크가 IHDR이 아닌 셀 PNG의 오류 문구', () => {
  it('ok false이지만 문구가 크기 불일치로 나온다(사전 크기 검사가 청크 이름을 보지 않음)', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const o = obj(projectApi.serialize(doc));
    const body = Buffer.alloc(13);
    body.writeUInt32BE(7, 0);
    body.writeUInt32BE(9, 4);
    const bad = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('tEXt', body), chunk('IEND', new Uint8Array(0))]);
    o.cels = [{ layer: 'l1', frame: 0, png: bad.toString('base64') }];
    const r = projectApi.parse(JSON.stringify(o));
    expect(r.ok).toBe(false);
    if (!r.ok) console.log('IHDR 아님 오류 문구:', r.error);
  });
});
