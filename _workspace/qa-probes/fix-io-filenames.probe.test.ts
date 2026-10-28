// fix-io-filenames 확인용(QA). 기대값은 수용 기준 문장에서 손으로 옮겨 적는다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { base64Api } from '../../src/io/base64';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { exportApi } from '../../src/io/export';
import { fileNameApi } from '../../src/io/filename';
import { pngApi } from '../../src/io/png';
import { projectApi } from '../../src/io/project';
import type { PixelDocument } from '../../src/core/types';

const { stem } = fileNameApi;

function docOf(name: string, w: number, h: number, frames = 1): PixelDocument {
  const doc = documentApi.create({ width: w, height: h, name });
  for (let i = 1; i < frames; i++) {
    const id = `qf${i}`;
    doc.frames.push({ id, duration: 100 });
    for (const layer of doc.layers) layer.cels.set(id, bufferApi.create(w, h));
  }
  return doc;
}

describe('수용 기준 1~3: stem', () => {
  it('예약 문자', () => {
    expect(stem('hero/run:1')).toBe('hero_run_1');
    expect(stem('a*b?c')).toBe('a_b_c');
    expect(stem('x<y>z|w')).toBe('x_y_z_w');
    expect(stem('p' + String.fromCharCode(92) + 'q')).toBe('p_q');
    expect(stem('say"hi"')).toBe('say_hi_');
  });
  it('앞뒤 정리와 기본 이름', () => {
    expect(stem('')).toBe('sprite');
    expect(stem('  ')).toBe('sprite');
    expect(stem('...')).toBe('sprite');
    expect(stem('.hero.')).toBe('hero');
    expect(stem('  달리기 1  ')).toBe('달리기 1');
  });
  it('제어 문자', () => {
    expect(stem('a' + String.fromCharCode(9) + 'b' + String.fromCharCode(10) + 'c' + String.fromCharCode(0x7f) + 'd')).toBe('a_b_c_d');
  });
  it('추가: U+0080(C1 제어)은 계약 범위 밖이라 그대로 둔다, 서로게이트 쌍은 쪼개지 않는다', () => {
    expect(stem('a\u0080b')).toBe('a\u0080b');
    expect(stem('🏃/🏃')).toBe('🏃_🏃');
    expect(Array.from(stem('🏃/🏃')).length).toBe(3);
  });
  it('추가: 같은 입력에 같은 결과, 입력 문자열 길이가 길어도 빨리 끝난다', () => {
    const long = 'a' + ' '.repeat(200000) + 'b' + ' '.repeat(200000);
    const t0 = Date.now();
    expect(stem(long)).toBe('a' + ' '.repeat(200000) + 'b');
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('수용 기준 4~6: 내보내기', () => {
  it("png 배율 2: 'hero_run_1@2x.png'", () => {
    const doc = docOf('hero/run:1', 32, 32);
    expect(exportApi.png(doc, { scale: 2, frameIndex: 0 }).filename).toBe('hero_run_1@2x.png');
  });
  it('시트 배율 1: PNG·JSON 이름, meta.image, frames[].filename, 내려받는 JSON 바이트', () => {
    const doc = docOf('hero/run:1', 32, 32, 2);
    const s = exportApi.sheet(doc, { scale: 1, layout: { kind: 'horizontal' }, padding: 0 });
    expect(s.png.filename).toBe('hero_run_1-sheet.png');
    expect(s.json.filename).toBe('hero_run_1-sheet.json');
    expect(s.data.meta.image).toBe('hero_run_1-sheet.png');
    expect(s.data.frames.map((f) => f.filename)).toEqual(['hero_run_1 0.png', 'hero_run_1 1.png']);
    const parsed = JSON.parse(new TextDecoder().decode(s.json.bytes)) as { meta: { image: string } };
    expect(parsed.meta.image).toBe('hero_run_1-sheet.png');
    // 문서 이름은 바뀌지 않는다
    expect(doc.name).toBe('hero/run:1');
  });
  it('거를 문자가 없는 이름: 이름 그대로', () => {
    const doc = docOf('hero', 2, 2, 2);
    expect(exportApi.png(doc, { scale: 1, frameIndex: 0 }).filename).toBe('hero.png');
    expect(exportApi.png(doc, { scale: 3, frameIndex: 0 }).filename).toBe('hero@3x.png');
    const s = exportApi.sheet(doc, { scale: 2, layout: { kind: 'grid', columns: 1 }, padding: 1 });
    expect(s.png.filename).toBe('hero-sheet@2x.png');
    expect(s.json.filename).toBe('hero-sheet@2x.json');
    expect(s.data.meta.image).toBe('hero-sheet@2x.png');
    expect(s.data.frames.map((f) => f.filename)).toEqual(['hero 0.png', 'hero 1.png']);
    expect(s.data.meta.size).toEqual({ w: 4, h: 9 });
    expect(s.data.frames[1].frame).toEqual({ x: 0, y: 5, w: 4, h: 4 });
  });
});

describe('수용 기준 7: 프로젝트 파일 이름', () => {
  it("'a:b' → 'a_b.pxe.json', 공백뿐 → 'sprite.pxe.json', 왕복 이름은 'a:b'", () => {
    const doc = docOf('a:b', 4, 4);
    expect(projectApi.filename(doc)).toBe('a_b.pxe.json');
    const text = projectApi.serialize(doc);
    expect((JSON.parse(text) as { name: string }).name).toBe('a:b');
    const r = projectApi.parse(text);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.doc.name).toBe('a:b');
    expect(projectApi.filename(docOf('   ', 4, 4))).toBe('sprite.pxe.json');
    expect(projectApi.filename(docOf('　', 4, 4))).toBe('sprite.pxe.json');
  });
});

describe('수용 기준 8: 셀 PNG 첫 청크', () => {
  function projectWithCel(cel: Uint8Array): string {
    const doc = docOf('hero', 4, 3);
    const o = JSON.parse(projectApi.serialize(doc)) as Record<string, unknown>;
    o.cels = [{ layer: doc.layers[0].id, frame: 0, png: base64Api.encode(cel) }];
    return JSON.stringify(o);
  }
  function cel(w: number, h: number): Uint8Array {
    const b = bufferApi.create(w, h);
    b.data.fill(255);
    return pngApi.encode(b);
  }
  it("2×2 셀의 12~15바이트를 'IHDZ'로 바꾸면 ok false, '문서 크기' 없음", () => {
    const bytes = cel(2, 2).slice();
    bytes[15] = 'Z'.charCodeAt(0);
    const r = projectApi.parse(projectWithCel(bytes));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).not.toContain('문서 크기');
      expect(r.error).toContain('첫 청크가 IHDR이 아닙니다');
    }
  });
  it("4×3(문서와 같은 크기) 셀의 12~15바이트를 'abcd'로 바꿔도 ok false, '문서 크기' 없음", () => {
    const bytes = cel(4, 3).slice();
    bytes.set([97, 98, 99, 100], 12);
    const r = projectApi.parse(projectWithCel(bytes));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toContain('문서 크기');
  });
  it('정상 IHDR의 2×2 셀은 문서 크기 오류(2×2, 4×3)', () => {
    const r = projectApi.parse(projectWithCel(cel(2, 2)));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('문서 크기');
      expect(r.error).toContain('2×2');
      expect(r.error).toContain('4×3');
    }
  });
  it('정상 4×3 셀은 읽힌다(회귀)', () => {
    const r = projectApi.parse(projectWithCel(cel(4, 3)));
    expect(r.ok).toBe(true);
    if (r.ok) expect(Array.from(r.doc.layers[0].cels.get(r.doc.frames[0].id)!.data.slice(0, 4))).toEqual([255, 255, 255, 255]);
  });
  it('32바이트로 자른 셀 PNG도 ok false이고 문서 크기 오류가 아니다', () => {
    const bytes = cel(2, 2).slice(0, 32);
    const r = projectApi.parse(projectWithCel(bytes));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toContain('문서 크기');
  });
});

describe('수용 기준 9: DOM 참조 없음', () => {
  it('filename.ts 코드에 document·window 식별자가 없다', () => {
    const src = readFileSync(new URL('../../src/io/filename.ts', import.meta.url), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/\b(document|window|globalThis|navigator)\b/);
  });
});

// 계약 범위 밖 문자. 헤드리스 Chrome(_workspace/tmp/fio-chrome/dl-names.mjs)으로 a.download 이름이 어떻게 저장되는지 확인한 결과:
//   '~hero.png' → '_hero.png', 'a​b.png' → 'a_b.png', '🏃‍♂️ 0.png' → '🏃_♂️ 0.png',
//   'a­b.png' → 'a_b.png', 'a﻿b.png' → 'a_b.png', 'a‮b.png' → 'a_b.png', 'a\u0080b.png'·'a\u0085b.png' → 'a_b.png'
// stem은 계약대로 이 문자들을 그대로 두므로, 이런 이름의 시트는 저장된 PNG 이름과 meta.image가 다르다(계약 변경 필요 기록).
describe('기록: 계약 범위 밖 문자에서 meta.image와 Chrome 저장 이름이 갈린다', () => {
  it("이름 '~hero'와 ZWJ 이모지 이름은 stem이 그대로 두어 meta.image가 Chrome 저장 이름과 다르다", () => {
    const tilde = exportApi.sheet(docOf('~hero', 2, 2), { scale: 1, layout: { kind: 'horizontal' }, padding: 0 });
    expect(tilde.data.meta.image).toBe('~hero-sheet.png'); // Chrome은 '_hero-sheet.png'로 저장한다
    const zwj = exportApi.sheet(docOf('🏃‍♂️', 2, 2), { scale: 1, layout: { kind: 'horizontal' }, padding: 0 });
    expect(zwj.data.meta.image).toBe('🏃‍♂️-sheet.png'); // Chrome은 U+200D를 '_'로 바꾼다
    expect(stem('a\u0085b')).toBe('a\u0085b');
    expect(stem('a​b')).toBe('a​b');
  });
});
