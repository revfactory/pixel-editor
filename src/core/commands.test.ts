import { describe, expect, it } from 'vitest';
import { bufferApi } from './buffer';
import { commandsApi } from './commands';
import { documentApi } from './document';
import { historyApi } from './history';
import type { Cel, Command, DocChange, FrameId, Layer, PixelBuffer, PixelDocument, RGBA } from './types';

// ASCII 격자 도우미: 문자마다 범례 색을 정해 셀을 만들고, 결과 셀을 다시 문자열 행으로 바꿔 비교한다.
// 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다).
const LEGEND: Readonly<Record<string, RGBA>> = {
  '.': { r: 0, g: 0, b: 0, a: 0 },
  K: { r: 0x08, g: 0x08, b: 0x08, a: 255 },
  C: { r: 0x08, g: 0xf8, b: 0xf8, a: 255 },
  M: { r: 0xc8, g: 0x08, b: 0xf8, a: 255 },
  W: { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 },
};

function grid(rows: readonly string[]): PixelBuffer {
  const height = rows.length;
  const width = rows[0].length;
  const data = new Uint8ClampedArray(width * height * 4);
  rows.forEach((row, y) => {
    if (row.length !== width) throw new Error(`행 ${y}의 길이가 ${width}가 아니다`);
    for (let x = 0; x < width; x++) {
      const c = LEGEND[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      const i = (y * width + x) * 4;
      data[i] = c.r;
      data[i + 1] = c.g;
      data[i + 2] = c.b;
      data[i + 3] = c.a;
    }
  });
  return { width, height, data };
}

function toRows(buf: PixelBuffer): string[] {
  const entries = Object.entries(LEGEND);
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const i = (y * buf.width + x) * 4;
      const d = buf.data;
      const hit = entries.find(([, c]) => c.r === d[i] && c.g === d[i + 1] && c.b === d[i + 2] && c.a === d[i + 3]);
      line += hit ? hit[0] : '?';
    }
    out.push(line);
  }
  return out;
}

interface LayerSpec {
  readonly id: string;
  readonly name?: string;
  readonly opacity?: number;
  /** 프레임 id → 격자 행 */
  readonly cels: Readonly<Record<string, readonly string[]>>;
}

/** 테스트 문서. 프레임 [id, 시간] 목록과 레이어 명세(아래부터)로 만든다 */
function makeDoc(frames: readonly (readonly [string, number])[], layers: readonly LayerSpec[]): PixelDocument {
  let width = 0;
  let height = 0;
  const built: Layer[] = layers.map((spec) => {
    const cels = new Map<FrameId, Cel>();
    for (const [fid] of frames) {
      const rows = spec.cels[fid];
      if (rows === undefined) throw new Error(`${spec.id}/${fid} 격자가 없다`);
      const buf = grid(rows);
      width = buf.width;
      height = buf.height;
      cels.set(fid, buf);
    }
    return { id: spec.id, name: spec.name ?? spec.id, visible: true, opacity: spec.opacity ?? 1, cels };
  });
  const doc: PixelDocument = {
    name: 'test',
    width,
    height,
    palette: [LEGEND.K, LEGEND.C].map((c) => ({ ...c })),
    layers: built,
    frames: frames.map(([id, duration]) => ({ id, duration })),
    tags: [],
  };
  expect(documentApi.validate(doc)).toEqual([]);
  return doc;
}

function rows(doc: PixelDocument, layerId: string, frameId: string): string[] {
  return toRows(documentApi.getCel(doc, layerId, frameId));
}

const layerIds = (doc: PixelDocument): string[] => doc.layers.map((l) => l.id);
const frameIds = (doc: PixelDocument): string[] => doc.frames.map((f) => f.id);

/**
 * 실행 취소 비교용 문서 요약: 구조와 셀마다 해시. 작업 전 요약과 되돌린 뒤 요약을 비교한다.
 * 셀은 프레임 순서로 적고 Map 크기를 따로 적는다(Map 삽입 순서는 문서 의미가 없다)
 */
function summary(doc: PixelDocument): string {
  return JSON.stringify({
    name: doc.name,
    palette: doc.palette.map((c) => [c.r, c.g, c.b, c.a]),
    frames: doc.frames.map((f) => [f.id, f.duration]),
    layers: doc.layers.map((l) => {
      const cel = (fid: string): string => {
        const c = l.cels.get(fid);
        return c === undefined ? '없음' : bufferApi.hash(c);
      };
      return {
        id: l.id,
        name: l.name,
        visible: l.visible,
        opacity: l.opacity,
        celCount: l.cels.size,
        cels: doc.frames.map((f) => [f.id, cel(f.id)]),
      };
    }),
  });
}

function nonNull(cmd: Command | null): Command {
  if (cmd === null) throw new Error('명령이 null이다');
  return cmd;
}

/** 레이어 3개(l1 아래 ~ l3 위), 프레임 3개(f1~f3) 4×2 문서. 셀마다 다른 그림 */
function richDoc(): PixelDocument {
  return makeDoc(
    [
      ['f1', 100],
      ['f2', 120],
      ['f3', 80],
    ],
    [
      { id: 'l1', name: '몸', cels: { f1: ['KK..', '....'], f2: ['.KK.', '....'], f3: ['..KK', '....'] } },
      { id: 'l2', name: '외곽선', opacity: 0.5, cels: { f1: ['....', 'C...'], f2: ['....', '.C..'], f3: ['....', '..C.'] } },
      { id: 'l3', name: '장식', cels: { f1: ['...M', '...M'], f2: ['W...', '....'], f3: ['....', 'WWWW'] } },
    ],
  );
}

describe('addLayer', () => {
  it("addLayer(doc,1,'외곽선')을 execute하면 레이어 2개가 되고 새 레이어는 1번 위치에 모든 프레임의 투명 셀을 가진다. undo하면 1개, redo하면 같은 id의 레이어가 다시 생긴다", () => {
    const doc = makeDoc(
      [
        ['f1', 100],
        ['f2', 100],
      ],
      [{ id: 'l1', name: '레이어 1', cels: { f1: ['K..', '.K.'], f2: ['..K', 'K..'] } }],
    );
    const history = historyApi.create(doc);
    history.execute(commandsApi.addLayer(doc, 1, '외곽선'));

    expect(doc.layers).toHaveLength(2);
    const added = doc.layers[1];
    expect(added.id).toBe('l2');
    expect(added.name).toBe('외곽선');
    expect(added.visible).toBe(true);
    expect(added.opacity).toBe(1);
    expect([...added.cels.keys()].sort()).toEqual(['f1', 'f2']);
    expect(rows(doc, 'l2', 'f1')).toEqual(['...', '...']);
    expect(rows(doc, 'l2', 'f2')).toEqual(['...', '...']);
    // 원래 레이어는 그대로다
    expect(rows(doc, 'l1', 'f1')).toEqual(['K..', '.K.']);
    expect(documentApi.validate(doc)).toEqual([]);

    expect(history.undo()).toBe(true);
    expect(layerIds(doc)).toEqual(['l1']);
    expect(documentApi.validate(doc)).toEqual([]);

    expect(history.redo()).toBe(true);
    expect(layerIds(doc)).toEqual(['l1', 'l2']);
    expect(doc.layers[1].name).toBe('외곽선');
    expect(documentApi.validate(doc)).toEqual([]);
  });

  it("이름을 생략하거나 공백만 주면 쓰이지 않은 가장 작은 '레이어 N'이 된다", () => {
    const doc = makeDoc(
      [['f1', 100]],
      [
        { id: 'l1', name: '레이어 1', cels: { f1: ['.'] } },
        { id: 'l2', name: '레이어 3', cels: { f1: ['.'] } },
      ],
    );
    const a = commandsApi.addLayer(doc, 2);
    a.apply(doc);
    expect(doc.layers[2].name).toBe('레이어 2');
    expect(doc.layers[2].id).toBe('l3');
    const b = commandsApi.addLayer(doc, 3, '   ');
    b.apply(doc);
    expect(doc.layers[3].name).toBe('레이어 4');
    const c = commandsApi.addLayer(doc, 0, '  그림자  ');
    c.apply(doc);
    expect(doc.layers[0].name).toBe('그림자');
  });

  it('index 0은 맨 아래, 레이어 수보다 큰 index는 맨 위에 넣는다', () => {
    const doc = richDoc();
    const bottom = commandsApi.addLayer(doc, 0, '바닥');
    bottom.apply(doc);
    expect(layerIds(doc)).toEqual(['l4', 'l1', 'l2', 'l3']);
    bottom.revert(doc);
    const top = commandsApi.addLayer(doc, 99, '맨 위');
    top.apply(doc);
    expect(layerIds(doc)).toEqual(['l1', 'l2', 'l3', 'l4']);
    expect(() => commandsApi.addLayer(doc, 1.5)).toThrow(RangeError);
  });

  it('새 레이어에 그린 획까지 실행 취소한 뒤 다시 실행하면 같은 id 레이어에 같은 화소가 돌아온다', () => {
    const doc = makeDoc([['f1', 100]], [{ id: 'l1', name: '레이어 1', cels: { f1: ['K..', '...'] } }]);
    const history = historyApi.create(doc);
    history.execute(commandsApi.addLayer(doc, 1));
    const tx = history.beginTransaction('펜');
    const cel = tx.cel('l2', 'f1');
    bufferApi.set(cel, 1, 1, LEGEND.C);
    bufferApi.set(cel, 2, 1, LEGEND.C);
    expect(tx.commit()).not.toBeNull();
    expect(rows(doc, 'l2', 'f1')).toEqual(['...', '.CC']);

    expect(history.undo()).toBe(true);
    expect(rows(doc, 'l2', 'f1')).toEqual(['...', '...']);
    expect(history.undo()).toBe(true);
    expect(layerIds(doc)).toEqual(['l1']);

    expect(history.redo()).toBe(true);
    expect(rows(doc, 'l2', 'f1')).toEqual(['...', '...']);
    expect(history.redo()).toBe(true);
    expect(rows(doc, 'l2', 'f1')).toEqual(['...', '.CC']);
    expect(rows(doc, 'l1', 'f1')).toEqual(['K..', '...']);
  });

  it("change.kinds는 'layers'와 'pixels'다(셀이 생긴다)", () => {
    const doc = richDoc();
    expect(commandsApi.addLayer(doc, 1).change.kinds).toEqual(['layers', 'pixels']);
  });

  it('1×1 문서에도 레이어를 더할 수 있다', () => {
    const doc = documentApi.create({ width: 1, height: 1 });
    const cmd = commandsApi.addLayer(doc, 1);
    cmd.apply(doc);
    expect(layerIds(doc)).toEqual(['l1', 'l2']);
    expect(rows(doc, 'l2', 'f1')).toEqual(['.']);
    expect(documentApi.validate(doc)).toEqual([]);
  });
});

describe('removeLayer', () => {
  it('레이어가 1개인 문서에서 removeLayer는 null이다. 화소가 있는 레이어를 지운 뒤 undo하면 같은 위치에 같은 화소(bufferApi.hash 일치)로 돌아온다', () => {
    const single = documentApi.create({ width: 4, height: 4 });
    expect(commandsApi.removeLayer(single, 'l1')).toBeNull();

    const doc = richDoc();
    const history = historyApi.create(doc);
    const hashesBefore = ['f1', 'f2', 'f3'].map((f) => bufferApi.hash(documentApi.getCel(doc, 'l2', f)));
    const before = summary(doc);

    history.execute(nonNull(commandsApi.removeLayer(doc, 'l2')));
    expect(layerIds(doc)).toEqual(['l1', 'l3']);
    expect(documentApi.validate(doc)).toEqual([]);

    expect(history.undo()).toBe(true);
    expect(layerIds(doc)).toEqual(['l1', 'l2', 'l3']);
    expect(doc.layers[1].name).toBe('외곽선');
    expect(doc.layers[1].opacity).toBe(0.5);
    expect(['f1', 'f2', 'f3'].map((f) => bufferApi.hash(documentApi.getCel(doc, 'l2', f)))).toEqual(hashesBefore);
    expect(rows(doc, 'l2', 'f2')).toEqual(['....', '.C..']);
    expect(summary(doc)).toBe(before);
  });

  it('맨 아래·맨 위 레이어를 지워도 되돌리면 원래 위치다', () => {
    const doc = richDoc();
    const before = summary(doc);
    const bottom = nonNull(commandsApi.removeLayer(doc, 'l1'));
    bottom.apply(doc);
    expect(layerIds(doc)).toEqual(['l2', 'l3']);
    bottom.revert(doc);
    expect(summary(doc)).toBe(before);
    const top = nonNull(commandsApi.removeLayer(doc, 'l3'));
    top.apply(doc);
    expect(layerIds(doc)).toEqual(['l1', 'l2']);
    top.revert(doc);
    expect(summary(doc)).toBe(before);
  });

  it("없는 레이어 id는 Error를 던지고, change.kinds는 'layers'와 'pixels'다", () => {
    const doc = richDoc();
    expect(() => commandsApi.removeLayer(doc, 'l9')).toThrow(Error);
    expect(nonNull(commandsApi.removeLayer(doc, 'l1')).change.kinds).toEqual(['layers', 'pixels']);
  });
});

describe('moveLayer', () => {
  it('moveLayer로 0번 레이어를 2번으로 옮긴 뒤 revert하면 원래 순서이고, 같은 위치로 옮기면 null이다', () => {
    const doc = richDoc();
    const cmd = nonNull(commandsApi.moveLayer(doc, 'l1', 2));
    cmd.apply(doc);
    expect(layerIds(doc)).toEqual(['l2', 'l3', 'l1']);
    cmd.revert(doc);
    expect(layerIds(doc)).toEqual(['l1', 'l2', 'l3']);
    expect(commandsApi.moveLayer(doc, 'l2', 1)).toBeNull();
  });

  it('위에서 아래로 옮기기, 범위 밖 위치는 끝으로 자르기', () => {
    const doc = richDoc();
    const down = nonNull(commandsApi.moveLayer(doc, 'l3', 0));
    down.apply(doc);
    expect(layerIds(doc)).toEqual(['l3', 'l1', 'l2']);
    down.revert(doc);
    expect(layerIds(doc)).toEqual(['l1', 'l2', 'l3']);
    const far = nonNull(commandsApi.moveLayer(doc, 'l1', 99));
    far.apply(doc);
    expect(layerIds(doc)).toEqual(['l2', 'l3', 'l1']);
    far.revert(doc);
    // 이미 맨 위인 레이어를 더 위로 옮기면 바뀌지 않는다
    expect(commandsApi.moveLayer(doc, 'l3', 99)).toBeNull();
    expect(commandsApi.moveLayer(doc, 'l1', -5)).toBeNull();
    expect(nonNull(commandsApi.moveLayer(doc, 'l2', 0)).change.kinds).toEqual(['layers']);
  });
});

describe('setLayerProps', () => {
  it("setLayerProps에 opacity 1.5를 주면 1로 잘리고, 이름 '   '만 준 경우는 null이다", () => {
    const doc = richDoc();
    const up = nonNull(commandsApi.setLayerProps(doc, 'l2', { opacity: 1.5 }));
    up.apply(doc);
    expect(doc.layers[1].opacity).toBe(1);
    up.revert(doc);
    expect(doc.layers[1].opacity).toBe(0.5);

    const down = nonNull(commandsApi.setLayerProps(doc, 'l2', { opacity: -0.3 }));
    down.apply(doc);
    expect(doc.layers[1].opacity).toBe(0);
    down.revert(doc);

    expect(commandsApi.setLayerProps(doc, 'l2', { name: '   ' })).toBeNull();
    // 이미 1인 레이어에 1.5를 주면 잘린 값이 같아 바꿀 것이 없다
    expect(commandsApi.setLayerProps(doc, 'l1', { opacity: 1.5 })).toBeNull();
  });

  it('이름 앞뒤 공백을 지우고, 여러 속성을 한 번에 바꾼 뒤 revert하면 모두 원래 값이다', () => {
    const doc = richDoc();
    const cmd = nonNull(commandsApi.setLayerProps(doc, 'l3', { name: '  눈  ', visible: false, opacity: 0.25 }));
    expect(cmd.change.kinds).toEqual(['layers']);
    cmd.apply(doc);
    expect(doc.layers[2]).toMatchObject({ name: '눈', visible: false, opacity: 0.25 });
    cmd.revert(doc);
    expect(doc.layers[2]).toMatchObject({ name: '장식', visible: true, opacity: 1 });
  });

  it('현재와 같은 값만 주면 null이고, 일부만 다르면 다른 값만 되돌린다', () => {
    const doc = richDoc();
    expect(commandsApi.setLayerProps(doc, 'l1', { name: '몸', visible: true, opacity: 1 })).toBeNull();
    expect(commandsApi.setLayerProps(doc, 'l1', {})).toBeNull();
    const cmd = nonNull(commandsApi.setLayerProps(doc, 'l1', { name: '   ', visible: false }));
    cmd.apply(doc);
    expect(doc.layers[0]).toMatchObject({ name: '몸', visible: false });
    // 명령을 만든 뒤 다른 속성이 바뀌어도 이 명령의 revert는 자기 속성만 되돌린다
    doc.layers[0].name = '다른 이름';
    cmd.revert(doc);
    expect(doc.layers[0]).toMatchObject({ name: '다른 이름', visible: true });
    expect(() => commandsApi.setLayerProps(doc, 'l9', { visible: false })).toThrow(Error);
  });
});

describe('addFrame', () => {
  it('index 위치에 모든 레이어의 투명 셀을 가진 새 프레임을 넣고, undo하면 셀까지 빠진다', () => {
    const doc = richDoc();
    const history = historyApi.create(doc);
    const before = summary(doc);
    history.execute(commandsApi.addFrame(doc, 1));
    expect(frameIds(doc)).toEqual(['f1', 'f4', 'f2', 'f3']);
    expect(doc.frames[1].duration).toBe(100);
    for (const l of ['l1', 'l2', 'l3']) expect(rows(doc, l, 'f4')).toEqual(['....', '....']);
    expect(documentApi.validate(doc)).toEqual([]);

    expect(history.undo()).toBe(true);
    expect(summary(doc)).toBe(before);
    for (const layer of doc.layers) expect(layer.cels.has('f4')).toBe(false);
  });

  it('duration은 반올림해 10~65535로 자르고, 끝 너머 index는 맨 뒤에 넣는다', () => {
    const doc = richDoc();
    const a = commandsApi.addFrame(doc, 99, 5);
    a.apply(doc);
    expect(frameIds(doc)).toEqual(['f1', 'f2', 'f3', 'f4']);
    expect(doc.frames[3].duration).toBe(10);
    a.revert(doc);
    const b = commandsApi.addFrame(doc, 0, 149.5);
    b.apply(doc);
    expect(frameIds(doc)).toEqual(['f4', 'f1', 'f2', 'f3']);
    expect(doc.frames[0].duration).toBe(150);
    expect(commandsApi.addFrame(doc, 0).change.kinds).toEqual(['frames', 'pixels']);
  });

  it('추가한 프레임에 그린 획까지 되돌렸다가 다시 실행하면 그림이 돌아온다', () => {
    const doc = makeDoc([['f1', 100]], [{ id: 'l1', cels: { f1: ['K.', '..'] } }]);
    const history = historyApi.create(doc);
    history.execute(commandsApi.addFrame(doc, 1, 200));
    const tx = history.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f2'), 1, 1, LEGEND.M);
    tx.commit();
    expect(rows(doc, 'l1', 'f2')).toEqual(['..', '.M']);
    history.undo();
    history.undo();
    expect(frameIds(doc)).toEqual(['f1']);
    history.redo();
    history.redo();
    expect(frameIds(doc)).toEqual(['f1', 'f2']);
    expect(doc.frames[1].duration).toBe(200);
    expect(rows(doc, 'l1', 'f2')).toEqual(['..', '.M']);
    expect(rows(doc, 'l1', 'f1')).toEqual(['K.', '..']);
  });
});

describe('duplicateFrame', () => {
  it('레이어 2개 문서에서 duplicateFrame(doc,0)은 1번 위치에 같은 시간·같은 화소의 새 프레임을 만들고, 사본 셀을 고쳐도 원본 셀은 바뀌지 않는다', () => {
    const doc = makeDoc(
      [['f1', 150]],
      [
        { id: 'l1', cels: { f1: ['KKK', 'K.K'] } },
        { id: 'l2', cels: { f1: ['C..', '..C'] } },
      ],
    );
    const history = historyApi.create(doc);
    history.execute(commandsApi.duplicateFrame(doc, 0));

    expect(frameIds(doc)).toEqual(['f1', 'f2']);
    expect(doc.frames[1].duration).toBe(150);
    expect(rows(doc, 'l1', 'f2')).toEqual(['KKK', 'K.K']);
    expect(rows(doc, 'l2', 'f2')).toEqual(['C..', '..C']);
    expect(documentApi.validate(doc)).toEqual([]);

    // 사본 셀을 고쳐도 원본 셀은 그대로다
    bufferApi.set(documentApi.getCel(doc, 'l1', 'f2'), 1, 1, LEGEND.W);
    bufferApi.set(documentApi.getCel(doc, 'l2', 'f2'), 0, 0, LEGEND.M);
    expect(rows(doc, 'l1', 'f2')).toEqual(['KKK', 'KWK']);
    expect(rows(doc, 'l1', 'f1')).toEqual(['KKK', 'K.K']);
    expect(rows(doc, 'l2', 'f1')).toEqual(['C..', '..C']);
  });

  it('가운데 프레임을 복제하면 바로 뒤에 들어가고, undo하면 모든 레이어에서 셀이 빠진다', () => {
    const doc = richDoc();
    const history = historyApi.create(doc);
    const before = summary(doc);
    history.execute(commandsApi.duplicateFrame(doc, 1));
    expect(frameIds(doc)).toEqual(['f1', 'f2', 'f4', 'f3']);
    expect(doc.frames[2].duration).toBe(120);
    expect(rows(doc, 'l1', 'f4')).toEqual(['.KK.', '....']);
    expect(rows(doc, 'l2', 'f4')).toEqual(['....', '.C..']);
    expect(rows(doc, 'l3', 'f4')).toEqual(['W...', '....']);
    history.undo();
    expect(summary(doc)).toBe(before);
    expect(() => commandsApi.duplicateFrame(doc, 3)).toThrow(RangeError);
  });
});

describe('removeFrame', () => {
  it('프레임이 1개면 removeFrame은 null이다. 3프레임 중 가운데를 지운 뒤 undo하면 같은 위치·같은 id·같은 셀로 돌아온다', () => {
    const single = documentApi.create({ width: 2, height: 2 });
    expect(commandsApi.removeFrame(single, 0)).toBeNull();

    const doc = richDoc();
    const history = historyApi.create(doc);
    const before = summary(doc);
    const celsBefore = doc.layers.map((l) => l.cels.get('f2'));

    history.execute(nonNull(commandsApi.removeFrame(doc, 1)));
    expect(frameIds(doc)).toEqual(['f1', 'f3']);
    for (const layer of doc.layers) expect(layer.cels.has('f2')).toBe(false);
    expect(documentApi.validate(doc)).toEqual([]);

    expect(history.undo()).toBe(true);
    expect(frameIds(doc)).toEqual(['f1', 'f2', 'f3']);
    expect(doc.frames[1]).toEqual({ id: 'f2', duration: 120 });
    // 같은 셀 객체가 돌아와 이후 화소 기록도 같은 셀을 찾는다
    expect(doc.layers.map((l) => l.cels.get('f2'))).toEqual(celsBefore);
    doc.layers.forEach((l, i) => expect(l.cels.get('f2')).toBe(celsBefore[i]));
    expect(rows(doc, 'l1', 'f2')).toEqual(['.KK.', '....']);
    expect(rows(doc, 'l3', 'f2')).toEqual(['W...', '....']);
    expect(summary(doc)).toBe(before);
  });

  it('첫·마지막 프레임 삭제도 되돌리면 원래 위치이고, 범위 밖 인덱스는 RangeError다', () => {
    const doc = richDoc();
    const before = summary(doc);
    const first = nonNull(commandsApi.removeFrame(doc, 0));
    first.apply(doc);
    expect(frameIds(doc)).toEqual(['f2', 'f3']);
    first.revert(doc);
    expect(summary(doc)).toBe(before);
    const last = nonNull(commandsApi.removeFrame(doc, 2));
    last.apply(doc);
    expect(frameIds(doc)).toEqual(['f1', 'f2']);
    last.revert(doc);
    expect(summary(doc)).toBe(before);
    expect(() => commandsApi.removeFrame(doc, 3)).toThrow(RangeError);
    expect(() => commandsApi.removeFrame(doc, -1)).toThrow(RangeError);
  });
});

describe('moveFrame', () => {
  it('moveFrame(doc,0,2)는 [f1,f2,f3]을 [f2,f3,f1]로 바꾸고 revert하면 원래 순서다', () => {
    const doc = richDoc();
    const cmd = nonNull(commandsApi.moveFrame(doc, 0, 2));
    cmd.apply(doc);
    expect(frameIds(doc)).toEqual(['f2', 'f3', 'f1']);
    // 셀은 프레임 id에 붙어 함께 움직인다
    expect(toRows(documentApi.celAt(doc, 0, 2))).toEqual(['KK..', '....']);
    cmd.revert(doc);
    expect(frameIds(doc)).toEqual(['f1', 'f2', 'f3']);
  });

  it('같은 위치면 null, 뒤에서 앞으로 옮기기, 끝 너머 위치는 맨 뒤로 자른다', () => {
    const doc = richDoc();
    expect(commandsApi.moveFrame(doc, 1, 1)).toBeNull();
    expect(commandsApi.moveFrame(doc, 2, 50)).toBeNull();
    const back = nonNull(commandsApi.moveFrame(doc, 2, 0));
    back.apply(doc);
    expect(frameIds(doc)).toEqual(['f3', 'f1', 'f2']);
    back.revert(doc);
    const far = nonNull(commandsApi.moveFrame(doc, 0, 50));
    far.apply(doc);
    expect(frameIds(doc)).toEqual(['f2', 'f3', 'f1']);
    far.revert(doc);
    expect(() => commandsApi.moveFrame(doc, 3, 0)).toThrow(RangeError);
    expect(nonNull(commandsApi.moveFrame(doc, 0, 1)).change.kinds).toEqual(['frames', 'pixels']);
  });
});

describe('setFrameDuration', () => {
  it('setFrameDuration의 ms 5는 10, 70000은 65535, 99.6은 100으로 저장된다', () => {
    const doc = makeDoc([['f1', 40]], [{ id: 'l1', cels: { f1: ['.'] } }]);
    const cases: readonly (readonly [number, number])[] = [
      [5, 10],
      [70000, 65535],
      [99.6, 100],
    ];
    for (const [ms, stored] of cases) {
      const cmd = nonNull(commandsApi.setFrameDuration(doc, 0, ms));
      cmd.apply(doc);
      expect(doc.frames[0].duration).toBe(stored);
      cmd.revert(doc);
      expect(doc.frames[0].duration).toBe(40);
    }
  });

  it('반올림한 값이 현재와 같으면 null, 숫자가 아니거나 범위 밖 인덱스면 RangeError다', () => {
    const doc = richDoc();
    expect(commandsApi.setFrameDuration(doc, 0, 100.4)).toBeNull();
    expect(commandsApi.setFrameDuration(doc, 0, 100)).toBeNull();
    expect(() => commandsApi.setFrameDuration(doc, 0, Number.NaN)).toThrow(RangeError);
    expect(() => commandsApi.setFrameDuration(doc, 5, 100)).toThrow(RangeError);
    expect(nonNull(commandsApi.setFrameDuration(doc, 1, 60)).change.kinds).toEqual(['frames', 'pixels']);
  });
});

describe('setPalette', () => {
  it('setPalette에 현재와 같은 색 목록을 주면 null이다', () => {
    const doc = richDoc();
    // 값이 같은 새 객체 목록이어도 null이다
    expect(
      commandsApi.setPalette(doc, [
        { r: 0x08, g: 0x08, b: 0x08, a: 255 },
        { r: 0x08, g: 0xf8, b: 0xf8, a: 255 },
      ]),
    ).toBeNull();
    expect(commandsApi.setPalette(doc, doc.palette)).toBeNull();
  });

  it('팔레트를 바꾸고 되돌리며, 넘긴 배열을 나중에 고쳐도 기록은 바뀌지 않는다', () => {
    const doc = richDoc();
    const colors: RGBA[] = [
      { r: 0x08, g: 0xf8, b: 0xf8, a: 255 },
      { r: 0x08, g: 0x08, b: 0x08, a: 255 },
      { r: 0xc8, g: 0x08, b: 0xf8, a: 128 },
    ];
    const cmd = nonNull(commandsApi.setPalette(doc, colors));
    expect(cmd.change.kinds).toEqual(['palette']);
    colors.length = 0;
    cmd.apply(doc);
    expect(doc.palette).toEqual([
      { r: 0x08, g: 0xf8, b: 0xf8, a: 255 },
      { r: 0x08, g: 0x08, b: 0x08, a: 255 },
      { r: 0xc8, g: 0x08, b: 0xf8, a: 128 },
    ]);
    // 문서 팔레트를 직접 고쳐도 명령이 붙잡은 값은 그대로다
    doc.palette[0] = { r: 1, g: 2, b: 3, a: 4 };
    cmd.revert(doc);
    expect(doc.palette).toEqual([
      { r: 0x08, g: 0x08, b: 0x08, a: 255 },
      { r: 0x08, g: 0xf8, b: 0xf8, a: 255 },
    ]);
    cmd.apply(doc);
    expect(doc.palette[0]).toEqual({ r: 0x08, g: 0xf8, b: 0xf8, a: 255 });
  });

  it('빈 팔레트도 받고, 0~255 정수가 아닌 채널은 RangeError다', () => {
    const doc = richDoc();
    const empty = nonNull(commandsApi.setPalette(doc, []));
    empty.apply(doc);
    expect(doc.palette).toEqual([]);
    empty.revert(doc);
    expect(doc.palette).toHaveLength(2);
    expect(() => commandsApi.setPalette(doc, [{ r: 256, g: 0, b: 0, a: 255 }])).toThrow(RangeError);
    expect(() => commandsApi.setPalette(doc, [{ r: 1.5, g: 0, b: 0, a: 255 }])).toThrow(RangeError);
  });
});

describe('rename', () => {
  it("앞뒤 공백을 지운 이름으로 바꾸고, 빈 이름이나 같은 이름이면 null이다. change.kinds는 'meta'다", () => {
    const doc = richDoc();
    const cmd = nonNull(commandsApi.rename(doc, '  runner  '));
    expect(cmd.change.kinds).toEqual(['meta']);
    cmd.apply(doc);
    expect(doc.name).toBe('runner');
    cmd.revert(doc);
    expect(doc.name).toBe('test');
    expect(commandsApi.rename(doc, '   ')).toBeNull();
    expect(commandsApi.rename(doc, ' test ')).toBeNull();
  });
});

describe('group', () => {
  /** 실행 기록을 남기는 시험용 명령 */
  function logged(name: string, log: string[], change: DocChange): Command {
    return {
      label: name,
      change,
      apply(): void {
        log.push(`apply ${name}`);
      },
      revert(): void {
        log.push(`revert ${name}`);
      },
    };
  }

  it('group은 하위 명령의 apply를 순서대로, revert를 역순으로 실행한다', () => {
    const doc = richDoc();
    const log: string[] = [];
    const g = commandsApi.group('묶음', [
      logged('A', log, { kinds: ['layers'] }),
      logged('B', log, { kinds: ['palette'] }),
      logged('C', log, { kinds: ['layers', 'meta'] }),
    ]);
    expect(g.label).toBe('묶음');
    g.apply(doc);
    expect(log).toEqual(['apply A', 'apply B', 'apply C']);
    log.length = 0;
    g.revert(doc);
    expect(log).toEqual(['revert C', 'revert B', 'revert A']);
    expect(g.change.kinds).toEqual(['layers', 'palette', 'meta']);
  });

  it('실제 명령 묶음을 history.execute하면 실행 취소 한 단계로 모두 되돌아간다', () => {
    const doc = richDoc();
    const history = historyApi.create(doc);
    const before = summary(doc);
    const g = commandsApi.group('이름과 팔레트', [
      nonNull(commandsApi.rename(doc, 'hero')),
      nonNull(commandsApi.setPalette(doc, [{ r: 0xf8, g: 0xd8, b: 0x08, a: 255 }])),
      nonNull(commandsApi.setLayerProps(doc, 'l1', { visible: false })),
    ]);
    history.execute(g);
    expect(doc.name).toBe('hero');
    expect(doc.palette).toEqual([{ r: 0xf8, g: 0xd8, b: 0x08, a: 255 }]);
    expect(doc.layers[0].visible).toBe(false);
    expect(history.undoDepth()).toBe(1);
    history.undo();
    expect(summary(doc)).toBe(before);
  });

  it('하위 명령 apply가 중간에 실패하면 앞선 하위 명령을 되돌리고 예외를 다시 던진다', () => {
    const doc = richDoc();
    const log: string[] = [];
    const failing: Command = {
      label: 'fail',
      change: { kinds: ['meta'] },
      apply(): void {
        throw new Error('실패');
      },
      revert(): void {},
    };
    const g = commandsApi.group('묶음', [logged('A', log, { kinds: ['meta'] }), logged('B', log, { kinds: ['meta'] }), failing]);
    expect(() => g.apply(doc)).toThrow('실패');
    expect(log).toEqual(['apply A', 'apply B', 'revert B', 'revert A']);
  });

  it("영역을 아는 'pixels' 하위 명령만 있으면 regions를 합치고, 영역을 모르는 'pixels'가 있으면 생략한다", () => {
    const log: string[] = [];
    const r1 = { layerId: 'l1', frameId: 'f1', rect: { x: 0, y: 0, w: 1, h: 1 } };
    const r2 = { layerId: 'l2', frameId: 'f1', rect: { x: 1, y: 1, w: 2, h: 1 } };
    const known = commandsApi.group('g', [
      logged('A', log, { kinds: ['pixels'], regions: [r1] }),
      logged('B', log, { kinds: ['layers'] }),
      logged('C', log, { kinds: ['pixels'], regions: [r2] }),
    ]);
    expect(known.change).toEqual({ kinds: ['pixels', 'layers'], regions: [r1, r2] });
    const unknown = commandsApi.group('g', [
      logged('A', log, { kinds: ['pixels'], regions: [r1] }),
      logged('B', log, { kinds: ['frames', 'pixels'] }),
    ]);
    expect(unknown.change).toEqual({ kinds: ['pixels', 'frames'] });
    expect(commandsApi.group('빈 묶음', []).change.kinds).toEqual([]);
  });
});

describe('apply·revert 반복', () => {
  it('모든 명령은 apply와 revert를 세 번 번갈아 불러도 매번 같은 결과다', () => {
    const factories: readonly (readonly [string, (doc: PixelDocument) => Command | null])[] = [
      ['addLayer', (d) => commandsApi.addLayer(d, 1, '새')],
      ['removeLayer', (d) => commandsApi.removeLayer(d, 'l2')],
      ['moveLayer', (d) => commandsApi.moveLayer(d, 'l3', 0)],
      ['setLayerProps', (d) => commandsApi.setLayerProps(d, 'l1', { name: '바뀜', visible: false, opacity: 0.2 })],
      ['addFrame', (d) => commandsApi.addFrame(d, 2, 300)],
      ['duplicateFrame', (d) => commandsApi.duplicateFrame(d, 2)],
      ['removeFrame', (d) => commandsApi.removeFrame(d, 0)],
      ['moveFrame', (d) => commandsApi.moveFrame(d, 2, 0)],
      ['setFrameDuration', (d) => commandsApi.setFrameDuration(d, 1, 33)],
      ['setPalette', (d) => commandsApi.setPalette(d, [{ r: 1, g: 2, b: 3, a: 255 }])],
      ['rename', (d) => commandsApi.rename(d, 'hero')],
    ];
    for (const [name, make] of factories) {
      const doc = richDoc();
      const before = summary(doc);
      const cmd = make(doc);
      if (cmd === null) throw new Error(`${name}가 null이다`);
      cmd.apply(doc);
      const after = summary(doc);
      expect(after, name).not.toBe(before);
      expect(documentApi.validate(doc), name).toEqual([]);
      for (let round = 0; round < 3; round++) {
        cmd.revert(doc);
        expect(summary(doc), `${name} revert ${round}`).toBe(before);
        cmd.apply(doc);
        expect(summary(doc), `${name} apply ${round}`).toBe(after);
      }
    }
  });
});
