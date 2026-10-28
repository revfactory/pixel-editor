// QA 확인용 테스트(io-export 1회차). 소스를 고치지 않고 경계 성질을 직접 확인한다.
import { describe, expect, it } from 'vitest';
import { bufferApi } from '../../src/core/buffer';
import { compositeApi } from '../../src/core/composite';
import { documentApi } from '../../src/core/document';
import type { PixelBuffer, PixelDocument, RGBA } from '../../src/core/types';
import { exportApi } from '../../src/io/export';
import { pngApi } from '../../src/io/png';
import type { SpriteSheetOptions } from '../../src/io/types';

function px(r: number, g: number, b: number, a: number): RGBA {
  return { r, g, b, a };
}

/** 2레이어(아래 불투명, 위 반투명·불투명도 0.6) + 숨긴 레이어 3프레임 5×3 문서. 프레임마다 다른 화소를 찍는다 */
function richDoc(): PixelDocument {
  const doc = documentApi.create({ width: 5, height: 3, name: 'probe' } as never);
  // 프레임 2개 추가
  doc.frames.push({ id: 'f2', duration: 80 }, { id: 'f3', duration: 250 });
  doc.layers[0].cels.set('f2', bufferApi.create(5, 3));
  doc.layers[0].cels.set('f3', bufferApi.create(5, 3));
  const top = documentApi.makeLayer(doc, '위');
  top.opacity = 0.6;
  doc.layers.push(top);
  const hidden = documentApi.makeLayer(doc, '숨김');
  hidden.visible = false;
  doc.layers.push(hidden);
  for (let f = 0; f < 3; f++) {
    const bottom = documentApi.celAt(doc, 0, f);
    bufferApi.set(bottom, f, 0, px(8, 8, 8, 255));
    bufferApi.set(bottom, 4, 2, px(10, 20, 30, 128));
    bufferApi.set(bottom, 2, 1, px(8, 248, 248, 255));
    const t = documentApi.celAt(doc, 1, f);
    bufferApi.set(t, 2, 1, px(200, 100, 50, 77));
    bufferApi.set(t, 3, f, px(248, 8, 248, 255));
    const h = documentApi.celAt(doc, 2, f);
    for (let y = 0; y < 3; y++) for (let x = 0; x < 5; x++) bufferApi.set(h, x, y, px(255, 255, 0, 255));
  }
  expect(documentApi.validate(doc)).toEqual([]);
  return doc;
}

function cropDecoded(sheetBuf: PixelBuffer, x: number, y: number, w: number, h: number): PixelBuffer {
  return bufferApi.crop(sheetBuf, { x, y, w, h });
}

describe('io-export 확인용', () => {
  const optsList: readonly SpriteSheetOptions[] = [
    { scale: 1, layout: { kind: 'horizontal' }, padding: 0 },
    { scale: 2, layout: { kind: 'horizontal' }, padding: 1 },
    { scale: 3, layout: { kind: 'grid', columns: 2 }, padding: 2 },
    { scale: 1, layout: { kind: 'grid', columns: 1 }, padding: 0 },
  ];

  it('시트의 각 frame 사각형을 잘라 낸 화소가 같은 배율 png() 결과와 바이트 단위로 같고, 사각형 밖은 모두 투명이다', () => {
    const doc = richDoc();
    for (const opts of optsList) {
      const sheet = exportApi.sheet(doc, opts);
      const decoded = pngApi.decode(sheet.png.bytes);
      expect([decoded.width, decoded.height]).toEqual([sheet.data.meta.size.w, sheet.data.meta.size.h]);
      const covered = new Uint8Array(decoded.width * decoded.height);
      sheet.data.frames.forEach((f, i) => {
        const single = pngApi.decode(exportApi.png(doc, { scale: opts.scale, frameIndex: i }).bytes);
        const part = cropDecoded(decoded, f.frame.x, f.frame.y, f.frame.w, f.frame.h);
        expect(bufferApi.equals(part, single)).toBe(true);
        for (let y = f.frame.y; y < f.frame.y + f.frame.h; y++)
          for (let x = f.frame.x; x < f.frame.x + f.frame.w; x++) covered[y * decoded.width + x] = 1;
      });
      for (let i = 0; i < covered.length; i++) {
        if (covered[i] === 0) expect(decoded.data[i * 4 + 3]).toBe(0);
      }
    }
  });

  it('scale s의 png()는 compositeFrame을 floor(X/s) 규칙으로 확대한 것과 같다(반투명 RGB 포함, 숨긴 노란 레이어 없음)', () => {
    const doc = richDoc();
    for (const s of [1, 2, 4, 8]) {
      for (let fi = 0; fi < 3; fi++) {
        const composed = compositeApi.compositeFrame(doc, fi);
        const decoded = pngApi.decode(exportApi.png(doc, { scale: s, frameIndex: fi }).bytes);
        expect([decoded.width, decoded.height]).toEqual([5 * s, 3 * s]);
        for (let Y = 0; Y < decoded.height; Y++)
          for (let X = 0; X < decoded.width; X++) {
            expect(bufferApi.get(decoded, X, Y)).toEqual(bufferApi.get(composed, Math.floor(X / s), Math.floor(Y / s)));
          }
        // 숨긴 레이어 색(255,255,0,255)이 하나도 없다
        for (let i = 0; i < decoded.data.length; i += 4) {
          const yellow = decoded.data[i] === 255 && decoded.data[i + 1] === 255 && decoded.data[i + 2] === 0;
          expect(yellow).toBe(false);
        }
      }
    }
  });

  it('json.bytes는 JSON.stringify(data, null, 2)의 UTF-8 바이트와 정확히 같다', () => {
    const doc = richDoc();
    const sheet = exportApi.sheet(doc, optsList[2]);
    const expected = new TextEncoder().encode(JSON.stringify(sheet.data, null, 2));
    expect(Array.from(sheet.json.bytes)).toEqual(Array.from(expected));
    expect(sheet.data.meta.layers.map((l) => l.name)).toEqual(['레이어 1', '위', '숨김']);
    expect(sheet.data.meta.layers.map((l) => l.opacity)).toEqual([255, 153, 255]);
    expect(sheet.data.frames.map((f) => f.duration)).toEqual([100, 80, 250]);
    expect(sheet.data.frames.map((f) => f.filename)).toEqual(['probe 0.png', 'probe 1.png', 'probe 2.png']);
    expect(sheet.json.filename).toBe('probe-sheet@3x.json');
    expect(sheet.data.meta.image).toBe('probe-sheet@3x.png');
  });

  it('layer opacity 반올림: 0→0, 0.002→1, 0.5→128, 1→255', () => {
    const doc = richDoc();
    const vals = [0, 0.002, 0.5, 1];
    const out: number[] = [];
    for (const v of vals) {
      doc.layers[1].opacity = v;
      out.push(exportApi.sheet(doc, optsList[0]).data.meta.layers[1].opacity);
    }
    expect(out).toEqual([0, 1, 128, 255]);
  });

  it('내보낸 data는 문서 tags와 참조를 공유하지 않는다(나중에 문서를 바꿔도 JSON이 그대로)', () => {
    const doc = richDoc();
    doc.tags.push({ name: 'run', from: 0, to: 2, direction: 'forward' });
    const sheet = exportApi.sheet(doc, optsList[0]);
    doc.tags[0].name = 'changed';
    doc.frames[0].duration = 999;
    expect(sheet.data.meta.frameTags).toEqual([{ name: 'run', from: 0, to: 2, direction: 'forward' }]);
    expect(sheet.data.frames[0].duration).toBe(100);
  });

  it('scale NaN·Infinity·-1, padding NaN·Infinity는 sheet에서 RangeError', () => {
    const doc = richDoc();
    for (const scale of [Number.NaN, Number.POSITIVE_INFINITY, -1, 2.0000001]) {
      expect(() => exportApi.sheet(doc, { scale, layout: { kind: 'horizontal' }, padding: 0 })).toThrow(RangeError);
      expect(() => exportApi.png(doc, { scale, frameIndex: 0 })).toThrow(RangeError);
    }
    for (const padding of [Number.NaN, Number.POSITIVE_INFINITY, -0.5]) {
      expect(() => exportApi.sheet(doc, { scale: 1, layout: { kind: 'horizontal' }, padding })).toThrow(RangeError);
    }
  });

  it('64×64 문서 6프레임, 배율 8, 3열, 간격 2 시트 크기는 1540×1026이고 IHDR·meta.size가 같다', () => {
    const doc = documentApi.create({ width: 64, height: 64, name: 'big' } as never);
    for (let i = 2; i <= 6; i++) {
      doc.frames.push({ id: `f${i}`, duration: 100 });
      doc.layers[0].cels.set(`f${i}`, bufferApi.create(64, 64));
    }
    const sheet = exportApi.sheet(doc, { scale: 8, layout: { kind: 'grid', columns: 3 }, padding: 2 });
    expect(sheet.data.meta.size).toEqual({ w: 1540, h: 1026 });
    const b = sheet.png.bytes;
    const w = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
    const h = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    expect([w, h]).toEqual([1540, 1026]);
    expect(sheet.png.filename).toBe('big-sheet@8x.png');
  });

  it('documentApi.create 기본 이름 문서는 sprite.png로 내보낸다', () => {
    const doc = documentApi.create({ width: 2, height: 2 } as never);
    expect(exportApi.png(doc, { scale: 1, frameIndex: 0 }).filename).toBe(`${doc.name}.png`);
  });
});

describe('io-export 확인용: 문서 이름에 경로 문자가 있을 때', () => {
  it('문서 이름의 / 와 : 가 파일 이름과 meta.image에 그대로 들어간다(브라우저가 내려받으며 바꾸면 meta.image와 실제 파일 이름이 달라진다)', () => {
    const doc = documentApi.create({ width: 2, height: 2, name: 'hero/run:1' } as never);
    const sheet = exportApi.sheet(doc, { scale: 1, layout: { kind: 'horizontal' }, padding: 0 });
    expect(sheet.png.filename).toBe('hero/run:1-sheet.png');
    expect(sheet.data.meta.image).toBe('hero/run:1-sheet.png');
    expect(exportApi.png(doc, { scale: 1, frameIndex: 0 }).filename).toBe('hero/run:1.png');
  });

  it('frames[].filename은 "{문서이름} {i}.png"라서 Phaser createFromAseprite가 찾는 프레임 키 "0","1"과 다르다', () => {
    const doc = documentApi.create({ width: 2, height: 2, name: 'hero' } as never);
    doc.frames.push({ id: 'f2', duration: 100 });
    doc.layers[0].cels.set('f2', bufferApi.create(2, 2));
    const sheet = exportApi.sheet(doc, { scale: 1, layout: { kind: 'horizontal' }, padding: 0 });
    expect(sheet.data.frames.map((f) => f.filename)).toEqual(['hero 0.png', 'hero 1.png']);
  });
});
