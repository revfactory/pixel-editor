import { describe, expect, it } from 'vitest';
import { documentApi } from './document';
import { DEFAULT_PALETTE } from './types';
import type { Cel, Layer, PixelDocument, RGBA } from './types';

// 테스트에서 쓰는 빈 셀. buffer.ts는 같은 웨이브라 쓰지 않는다
function blank(width: number, height: number): Cel {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function setPixel(cel: Cel, x: number, y: number, c: RGBA): void {
  const i = (y * cel.width + x) * 4;
  cel.data[i] = c.r;
  cel.data[i + 1] = c.g;
  cel.data[i + 2] = c.b;
  cel.data[i + 3] = c.a;
}

function pixel(cel: Cel, x: number, y: number): [number, number, number, number] {
  const i = (y * cel.width + x) * 4;
  return [cel.data[i], cel.data[i + 1], cel.data[i + 2], cel.data[i + 3]];
}

/** 프레임 f1·f2, 레이어 l1·l2를 가진 4×3 문서 */
function twoByTwo(): PixelDocument {
  const doc = documentApi.create({ width: 4, height: 3 });
  doc.frames.push({ id: 'f2', duration: 150 });
  doc.layers[0].cels.set('f2', blank(4, 3));
  doc.layers.push(documentApi.makeLayer(doc, '레이어 2'));
  return doc;
}

const RED: RGBA = { r: 255, g: 0, b: 0, a: 255 };

describe('documentApi.create', () => {
  it("create({width:32,height:32})는 레이어 1개(id 'l1', 이름 '레이어 1', visible true, opacity 1), 프레임 1개(id 'f1', duration 100), 길이 4096이고 모두 0인 셀, DEFAULT_PALETTE와 같은 값의 팔레트, 빈 tags를 가진 문서를 만들고 validate 결과가 []이다", () => {
    const doc = documentApi.create({ width: 32, height: 32 });
    expect(doc.width).toBe(32);
    expect(doc.height).toBe(32);
    expect(doc.name).toBe('sprite');
    expect(doc.layers).toHaveLength(1);
    const layer = doc.layers[0];
    expect(layer.id).toBe('l1');
    expect(layer.name).toBe('레이어 1');
    expect(layer.visible).toBe(true);
    expect(layer.opacity).toBe(1);
    expect(doc.frames).toEqual([{ id: 'f1', duration: 100 }]);
    expect([...layer.cels.keys()]).toEqual(['f1']);
    const cel = layer.cels.get('f1');
    expect(cel).toBeDefined();
    if (cel === undefined) return;
    expect(cel.width).toBe(32);
    expect(cel.height).toBe(32);
    expect(cel.data).toBeInstanceOf(Uint8ClampedArray);
    expect(cel.data.length).toBe(4096);
    expect(cel.data.every((v) => v === 0)).toBe(true);
    expect(doc.palette).toEqual(DEFAULT_PALETTE);
    expect(doc.palette).toHaveLength(15);
    expect(doc.tags).toEqual([]);
    expect(documentApi.validate(doc)).toEqual([]);
  });

  it('create로 만든 문서의 팔레트를 고쳐도 DEFAULT_PALETTE는 바뀌지 않는다', () => {
    const before = DEFAULT_PALETTE.map((c) => ({ ...c }));
    const doc = documentApi.create({ width: 8, height: 8 });
    // 배열도 객체도 새것이어야 한다
    expect(doc.palette).not.toBe(DEFAULT_PALETTE);
    doc.palette.forEach((c, i) => expect(c).not.toBe(DEFAULT_PALETTE[i]));
    doc.palette[0] = { r: 1, g: 2, b: 3, a: 4 };
    doc.palette.push({ r: 9, g: 9, b: 9, a: 255 });
    doc.palette.splice(1, 1);
    expect(DEFAULT_PALETTE).toEqual(before);
    expect(DEFAULT_PALETTE).toHaveLength(15);
  });

  it('create에 width 0, 513, 31.5를 넣으면 각각 RangeError를 던진다', () => {
    expect(() => documentApi.create({ width: 0, height: 16 })).toThrow(RangeError);
    expect(() => documentApi.create({ width: 513, height: 16 })).toThrow(RangeError);
    expect(() => documentApi.create({ width: 31.5, height: 16 })).toThrow(RangeError);
    // 높이와 NaN도 같은 규칙
    expect(() => documentApi.create({ width: 16, height: 0 })).toThrow(RangeError);
    expect(() => documentApi.create({ width: Number.NaN, height: 16 })).toThrow(RangeError);
  });

  it('경계 크기 1×1과 512×512는 만들 수 있다', () => {
    const tiny = documentApi.create({ width: 1, height: 1 });
    expect(documentApi.celAt(tiny, 0, 0).data).toEqual(new Uint8ClampedArray(4));
    expect(documentApi.validate(tiny)).toEqual([]);
    const big = documentApi.create({ width: 512, height: 512 });
    expect(documentApi.celAt(big, 0, 0).data.length).toBe(512 * 512 * 4);
  });

  it('palette와 name을 넣으면 사본과 그 이름을 쓰고, 빈 이름은 기본 이름이 된다', () => {
    const colors: RGBA[] = [{ r: 8, g: 248, b: 248, a: 255 }];
    const doc = documentApi.create({ width: 2, height: 2, name: 'hero', palette: colors });
    expect(doc.name).toBe('hero');
    expect(doc.palette).toEqual([{ r: 8, g: 248, b: 248, a: 255 }]);
    expect(doc.palette[0]).not.toBe(colors[0]);
    expect(documentApi.create({ width: 2, height: 2, name: '   ' }).name).toBe('sprite');
  });
});

describe('documentApi 조회', () => {
  it("레이어 id가 l1, l3인 문서에서 uniqueId(doc,'l')는 'l2'다", () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const l3: Layer = { id: 'l3', name: '레이어 3', visible: true, opacity: 1, cels: new Map([['f1', blank(2, 2)]]) };
    doc.layers.push(l3);
    expect(documentApi.uniqueId(doc, 'l')).toBe('l2');
    // 빈 번호가 없으면 다음 번호
    expect(documentApi.uniqueId(documentApi.create({ width: 2, height: 2 }), 'l')).toBe('l2');
    // 프레임 id는 프레임 목록에서 찾는다
    expect(documentApi.uniqueId(doc, 'f')).toBe('f2');
    doc.frames.push({ id: 'f2', duration: 100 }, { id: 'f4', duration: 100 });
    expect(documentApi.uniqueId(doc, 'f')).toBe('f3');
  });

  it('findLayer·layerIndex·frameIndex는 id로 찾고 없으면 undefined·-1이다', () => {
    const doc = twoByTwo();
    expect(documentApi.findLayer(doc, 'l2')).toBe(doc.layers[1]);
    expect(documentApi.findLayer(doc, 'l9')).toBeUndefined();
    expect(documentApi.layerIndex(doc, 'l1')).toBe(0);
    expect(documentApi.layerIndex(doc, 'l2')).toBe(1);
    expect(documentApi.layerIndex(doc, 'nope')).toBe(-1);
    expect(documentApi.frameIndex(doc, 'f2')).toBe(1);
    expect(documentApi.frameIndex(doc, 'f9')).toBe(-1);
  });

  it('getCel과 celAt은 같은 실제 셀 객체를 돌려준다', () => {
    const doc = twoByTwo();
    expect(documentApi.getCel(doc, 'l2', 'f2')).toBe(doc.layers[1].cels.get('f2'));
    expect(documentApi.celAt(doc, 1, 1)).toBe(doc.layers[1].cels.get('f2'));
    expect(documentApi.celAt(doc, 0, 1)).toBe(documentApi.getCel(doc, 'l1', 'f2'));
  });

  it('getCel과 celAt에 없는 id나 범위 밖 인덱스를 넣으면 Error를 던진다', () => {
    const doc = twoByTwo();
    expect(() => documentApi.getCel(doc, 'l9', 'f1')).toThrow(Error);
    expect(() => documentApi.getCel(doc, 'l1', 'f9')).toThrow(Error);
    expect(() => documentApi.celAt(doc, 2, 0)).toThrow(Error);
    expect(() => documentApi.celAt(doc, -1, 0)).toThrow(Error);
    expect(() => documentApi.celAt(doc, 0, 2)).toThrow(Error);
    expect(() => documentApi.celAt(doc, 0, -1)).toThrow(Error);
    expect(() => documentApi.celAt(doc, 0.5, 0)).toThrow(Error);
    // 프레임은 있지만 셀이 Map에서 빠진 경우
    doc.layers[1].cels.delete('f2');
    expect(() => documentApi.getCel(doc, 'l2', 'f2')).toThrow(Error);
    expect(() => documentApi.celAt(doc, 1, 1)).toThrow(Error);
  });
});

describe('documentApi.makeLayer', () => {
  it('makeLayer는 문서의 프레임 수만큼 투명 셀을 가진 레이어를 만들고 doc.layers는 바꾸지 않는다', () => {
    const doc = documentApi.create({ width: 3, height: 2 });
    doc.frames.push({ id: 'f2', duration: 100 }, { id: 'f3', duration: 100 });
    doc.layers[0].cels.set('f2', blank(3, 2));
    doc.layers[0].cels.set('f3', blank(3, 2));
    const layersBefore = doc.layers;
    const layer = documentApi.makeLayer(doc, '외곽선');

    expect(doc.layers).toBe(layersBefore);
    expect(doc.layers).toHaveLength(1);
    expect(layer.id).toBe('l2');
    expect(layer.name).toBe('외곽선');
    expect(layer.visible).toBe(true);
    expect(layer.opacity).toBe(1);
    expect([...layer.cels.keys()]).toEqual(['f1', 'f2', 'f3']);
    for (const cel of layer.cels.values()) {
      expect(cel.width).toBe(3);
      expect(cel.height).toBe(2);
      expect(cel.data).toEqual(new Uint8ClampedArray(24));
    }
    // 셀마다 다른 버퍼여야 한 셀을 칠해도 다른 프레임이 바뀌지 않는다
    const datas = [...layer.cels.values()].map((c) => c.data);
    expect(new Set(datas).size).toBe(3);
    doc.layers.push(layer);
    expect(documentApi.validate(doc)).toEqual([]);
  });
});

describe('documentApi.clone', () => {
  it('clone한 문서의 셀 화소를 바꿔도 원본 셀 data는 바뀌지 않는다', () => {
    const doc = twoByTwo();
    setPixel(documentApi.getCel(doc, 'l1', 'f1'), 1, 1, RED);
    const originalBytes = new Uint8ClampedArray(documentApi.getCel(doc, 'l1', 'f1').data);

    const copy = documentApi.clone(doc);
    expect(pixel(documentApi.getCel(copy, 'l1', 'f1'), 1, 1)).toEqual([255, 0, 0, 255]);

    setPixel(documentApi.getCel(copy, 'l1', 'f1'), 1, 1, { r: 0, g: 0, b: 255, a: 255 });
    setPixel(documentApi.getCel(copy, 'l2', 'f2'), 0, 0, RED);
    expect(documentApi.getCel(doc, 'l1', 'f1').data).toEqual(originalBytes);
    expect(pixel(documentApi.getCel(doc, 'l2', 'f2'), 0, 0)).toEqual([0, 0, 0, 0]);
  });

  it('clone은 배열·Map·레이어·프레임·팔레트를 모두 새로 만든다', () => {
    const doc = twoByTwo();
    doc.tags.push({ name: 'run', from: 0, to: 1, direction: 'forward' });
    const copy = documentApi.clone(doc);
    expect(copy).toEqual(doc);
    expect(copy.layers).not.toBe(doc.layers);
    expect(copy.layers[0]).not.toBe(doc.layers[0]);
    expect(copy.layers[0].cels).not.toBe(doc.layers[0].cels);
    expect(copy.frames[0]).not.toBe(doc.frames[0]);
    expect(copy.palette[0]).not.toBe(doc.palette[0]);
    expect(copy.tags[0]).not.toBe(doc.tags[0]);

    copy.layers[1].name = '바뀜';
    copy.layers[1].visible = false;
    copy.frames[0].duration = 300;
    copy.palette.pop();
    copy.layers[0].cels.delete('f2');
    expect(doc.layers[1].name).toBe('레이어 2');
    expect(doc.layers[1].visible).toBe(true);
    expect(doc.frames[0].duration).toBe(100);
    expect(doc.palette).toHaveLength(15);
    expect(doc.layers[0].cels.has('f2')).toBe(true);
    expect(documentApi.validate(doc)).toEqual([]);
  });
});

describe('documentApi.validate', () => {
  it('셀 하나를 Map에서 지운 문서, 셀 크기가 다른 문서, duration이 5인 프레임이 있는 문서에 validate를 실행하면 각각 빈 배열이 아니다', () => {
    const missing = twoByTwo();
    missing.layers[1].cels.delete('f1');
    const missingErrors = documentApi.validate(missing);
    expect(missingErrors).toHaveLength(1);
    expect(missingErrors[0]).toContain('l2');
    expect(missingErrors[0]).toContain('f1');

    const wrongSize = twoByTwo();
    wrongSize.layers[0].cels.set('f2', blank(3, 3));
    expect(documentApi.validate(wrongSize)).toHaveLength(1);

    const shortDuration = twoByTwo();
    shortDuration.frames[1].duration = 5;
    expect(documentApi.validate(shortDuration)).toHaveLength(1);
  });

  it('레이어·프레임 0개, id 중복, 불투명도·시간 범위, 버퍼 공유, 남은 셀을 위반으로 알린다', () => {
    const noLayers = documentApi.create({ width: 2, height: 2 });
    noLayers.layers = [];
    expect(documentApi.validate(noLayers)).toEqual(['레이어가 하나도 없습니다.']);

    const noFrames = documentApi.create({ width: 2, height: 2 });
    noFrames.frames = [];
    noFrames.layers[0].cels.clear();
    expect(documentApi.validate(noFrames)).toEqual(['프레임이 하나도 없습니다.']);

    const dupLayer = twoByTwo();
    dupLayer.layers.push({ id: 'l1', name: '중복', visible: true, opacity: 1, cels: new Map([['f1', blank(4, 3)], ['f2', blank(4, 3)]]) });
    expect(documentApi.validate(dupLayer)).toHaveLength(1);

    const dupFrame = documentApi.create({ width: 2, height: 2 });
    dupFrame.frames.push({ id: 'f1', duration: 100 });
    expect(documentApi.validate(dupFrame)).toHaveLength(1);

    const badOpacity = twoByTwo();
    badOpacity.layers[0].opacity = 1.5;
    badOpacity.layers[1].opacity = -0.1;
    expect(documentApi.validate(badOpacity)).toHaveLength(2);

    const badDuration = twoByTwo();
    badDuration.frames[0].duration = 100.5;
    badDuration.frames[1].duration = 65536;
    expect(documentApi.validate(badDuration)).toHaveLength(2);

    // 경계 값 10ms·65535ms와 불투명도 0은 허용
    const edges = twoByTwo();
    edges.frames[0].duration = 10;
    edges.frames[1].duration = 65535;
    edges.layers[1].opacity = 0;
    expect(documentApi.validate(edges)).toEqual([]);

    const shared = twoByTwo();
    shared.layers[1].cels.set('f2', documentApi.getCel(shared, 'l1', 'f2'));
    expect(documentApi.validate(shared)).toHaveLength(1);

    const leftover = twoByTwo();
    leftover.layers[0].cels.set('f7', blank(4, 3));
    expect(documentApi.validate(leftover)).toHaveLength(1);

    const shortData = twoByTwo();
    shortData.layers[0].cels.set('f1', { width: 4, height: 3, data: new Uint8ClampedArray(8) });
    expect(documentApi.validate(shortData)).toHaveLength(1);
  });

  it('위반 문장은 한국어 문장 하나씩이다', () => {
    const doc = twoByTwo();
    doc.frames[1].duration = 5;
    doc.layers[0].opacity = 2;
    const errors = documentApi.validate(doc);
    expect(errors).toHaveLength(2);
    for (const e of errors) {
      expect(e).toMatch(/[가-힣]/);
      expect(e.trim()).toBe(e);
      expect(e.endsWith('.')).toBe(true);
    }
  });
});
