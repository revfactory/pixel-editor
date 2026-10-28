import { describe, expect, it } from 'vitest';
import { bufferApi } from './buffer';
import { historyApi } from './history';
import { HISTORY_LIMIT } from './types';
import type { Cel, Command, DocChange, HistorySource, Layer, PixelBuffer, PixelDocument, RGBA } from './types';

// ASCII 격자 도우미: 문자마다 범례 색을 정해 버퍼를 만들고, 결과 버퍼를 다시 문자열 행으로 바꿔 비교한다.
// 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다).
type Legend = Readonly<Record<string, RGBA>>;

const LEGEND: Legend = {
  '.': { r: 0, g: 0, b: 0, a: 0 },
  A: { r: 255, g: 0, b: 0, a: 255 },
  B: { r: 0, g: 0, b: 255, a: 255 },
  C: { r: 0, g: 255, b: 0, a: 255 },
};
const COLOR_A = LEGEND.A;
const COLOR_B = LEGEND.B;
const COLOR_C = LEGEND.C;

function grid(rows: readonly string[]): PixelBuffer {
  const height = rows.length;
  const width = height > 0 ? rows[0].length : 0;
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

/** 레이어 id → 프레임 id → 격자 행. 문서 모델 구현(같은 웨이브)을 쓰지 않고 테스트 안에서 직접 만든다 */
function makeDoc(cels: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>, frameIds: readonly string[]): PixelDocument {
  const layers: Layer[] = [];
  let width = 0;
  let height = 0;
  for (const [layerId, byFrame] of Object.entries(cels)) {
    const map = new Map<string, Cel>();
    for (const frameId of frameIds) {
      const rows = byFrame[frameId];
      if (rows === undefined) throw new Error(`${layerId}/${frameId} 격자가 없다`);
      const buf = grid(rows);
      width = buf.width;
      height = buf.height;
      map.set(frameId, buf);
    }
    layers.push({ id: layerId, name: layerId, visible: true, opacity: 1, cels: map });
  }
  return {
    name: 'test',
    width,
    height,
    palette: [],
    layers,
    frames: frameIds.map((id) => ({ id, duration: 100 })),
    tags: [],
  };
}

function celOf(doc: PixelDocument, layerId: string, frameId: string): Cel {
  const cel = doc.layers.find((l) => l.id === layerId)?.cels.get(frameId);
  if (cel === undefined) throw new Error(`${layerId}/${frameId} 셀이 없다`);
  return cel;
}

/** doc.name을 바꾸는 명령. 실행 순서를 이름으로 확인한다 */
function renameCommand(from: string, to: string): Command {
  return {
    label: `rename ${to}`,
    change: { kinds: ['meta'] },
    apply(doc: PixelDocument): void {
      doc.name = to;
    },
    revert(doc: PixelDocument): void {
      doc.name = from;
    },
  };
}

describe('트랜잭션 commit과 실행 취소', () => {
  it('beginTransaction → cel()로 3화소를 바꿈 → commit 뒤 undoDepth 1이다. undo 뒤 셀이 작업 전 사본과 같고(equals), redo 뒤 작업 후 사본과 같다', () => {
    const doc = makeDoc({ l1: { f1: ['A...', '....', '..B.'] } }, ['f1']);
    const history = historyApi.create(doc);
    const cel = celOf(doc, 'l1', 'f1');
    const before = bufferApi.clone(cel);

    const tx = history.beginTransaction('펜');
    expect(history.activeTransaction()).toBe(tx);
    const c = tx.cel('l1', 'f1');
    expect(c).toBe(cel);
    bufferApi.set(c, 1, 0, COLOR_B);
    bufferApi.set(c, 2, 1, COLOR_B);
    bufferApi.set(c, 3, 2, COLOR_A);
    expect(toRows(cel)).toEqual(['AB..', '..B.', '..BA']);
    const after = bufferApi.clone(cel);

    const cmd = tx.commit();
    expect(cmd).not.toBeNull();
    expect(cmd?.label).toBe('펜');
    expect(cmd?.change.kinds).toEqual(['pixels']);
    expect(cmd?.change.regions).toEqual([{ layerId: 'l1', frameId: 'f1', rect: { x: 1, y: 0, w: 3, h: 3 } }]);
    expect(history.undoDepth()).toBe(1);
    expect(tx.isActive()).toBe(false);
    expect(history.activeTransaction()).toBeNull();

    // 실행 취소·다시 실행을 두 번 반복해도 같은 결과가 나와야 한다
    for (let round = 0; round < 2; round++) {
      expect(history.undo()).toBe(true);
      expect(bufferApi.equals(cel, before)).toBe(true);
      expect(toRows(cel)).toEqual(['A...', '....', '..B.']);
      expect(history.undoDepth()).toBe(0);
      expect(history.redoDepth()).toBe(1);

      expect(history.redo()).toBe(true);
      expect(bufferApi.equals(cel, after)).toBe(true);
      expect(history.undoDepth()).toBe(1);
      expect(history.redoDepth()).toBe(0);
    }
  });

  it('여러 셀을 고친 트랜잭션은 셀별 영역을 담은 명령 하나가 되고 실행 취소 한 번으로 모두 되돌아간다', () => {
    const doc = makeDoc(
      {
        l1: { f1: ['...', '...'], f2: ['...', '...'] },
        l2: { f1: ['CCC', 'CCC'], f2: ['...', '...'] },
      },
      ['f1', 'f2'],
    );
    const history = historyApi.create(doc);
    const tx = history.beginTransaction('외곽선');
    bufferApi.set(tx.cel('l1', 'f2'), 0, 1, COLOR_A);
    bufferApi.set(tx.cel('l2', 'f1'), 2, 0, COLOR_B);
    bufferApi.set(tx.cel('l2', 'f1'), 1, 1, COLOR_B);
    // 읽기만 한 셀은 기록에 들어가지 않는다
    tx.cel('l1', 'f1');
    const cmd = tx.commit();

    expect(history.undoDepth()).toBe(1);
    expect(cmd?.change.regions).toEqual([
      { layerId: 'l1', frameId: 'f2', rect: { x: 0, y: 1, w: 1, h: 1 } },
      { layerId: 'l2', frameId: 'f1', rect: { x: 1, y: 0, w: 2, h: 2 } },
    ]);
    expect(toRows(celOf(doc, 'l1', 'f2'))).toEqual(['...', 'A..']);
    expect(toRows(celOf(doc, 'l2', 'f1'))).toEqual(['CCB', 'CBC']);

    expect(history.undo()).toBe(true);
    expect(toRows(celOf(doc, 'l1', 'f2'))).toEqual(['...', '...']);
    expect(toRows(celOf(doc, 'l2', 'f1'))).toEqual(['CCC', 'CCC']);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['...', '...']);
    expect(toRows(celOf(doc, 'l2', 'f2'))).toEqual(['...', '...']);

    expect(history.redo()).toBe(true);
    expect(toRows(celOf(doc, 'l1', 'f2'))).toEqual(['...', 'A..']);
    expect(toRows(celOf(doc, 'l2', 'f1'))).toEqual(['CCB', 'CBC']);
  });

  it('1×1 문서에서도 화소 하나의 변경을 기록하고 되돌린다', () => {
    const doc = makeDoc({ l1: { f1: ['.'] } }, ['f1']);
    const history = historyApi.create(doc);
    const tx = history.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, COLOR_A);
    expect(tx.commit()?.change.regions).toEqual([{ layerId: 'l1', frameId: 'f1', rect: { x: 0, y: 0, w: 1, h: 1 } }]);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['A']);
    expect(history.undo()).toBe(true);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['.']);
  });

  it('레이어 순서가 바뀌어도 화소 명령은 레이어 id로 셀을 찾아 되돌린다', () => {
    const doc = makeDoc({ l1: { f1: ['..'] }, l2: { f1: ['..'] } }, ['f1']);
    const history = historyApi.create(doc);
    const tx = history.beginTransaction('펜');
    bufferApi.set(tx.cel('l2', 'f1'), 1, 0, COLOR_C);
    tx.commit();
    doc.layers.reverse();
    expect(history.undo()).toBe(true);
    expect(toRows(celOf(doc, 'l2', 'f1'))).toEqual(['..']);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['..']);
  });

  it('화소를 바꾸지 않고 commit하면 null을 돌려주고 undoDepth가 그대로다', () => {
    const doc = makeDoc({ l1: { f1: ['A.', '..'] } }, ['f1']);
    const history = historyApi.create(doc);
    const sources: HistorySource[] = [];

    // 기록 하나를 만들어 둔 뒤 확인한다
    const first = history.beginTransaction('펜');
    bufferApi.set(first.cel('l1', 'f1'), 1, 1, COLOR_B);
    first.commit();
    expect(history.undoDepth()).toBe(1);
    history.onChange((_change, source) => sources.push(source));

    // 셀을 받기만 하고 바꾸지 않음
    const untouched = history.beginTransaction('펜');
    untouched.cel('l1', 'f1');
    expect(untouched.commit()).toBeNull();
    expect(history.undoDepth()).toBe(1);
    expect(untouched.isActive()).toBe(false);
    expect(history.activeTransaction()).toBeNull();

    // 바꿨다가 같은 값으로 되돌림
    const sameAgain = history.beginTransaction('펜');
    const c = sameAgain.cel('l1', 'f1');
    bufferApi.set(c, 0, 0, COLOR_C);
    bufferApi.set(c, 0, 0, COLOR_A);
    expect(sameAgain.commit()).toBeNull();
    expect(history.undoDepth()).toBe(1);

    // 셀을 하나도 받지 않음
    expect(history.beginTransaction('빈 작업').commit()).toBeNull();
    expect(history.undoDepth()).toBe(1);
    expect(sources).toEqual([]);

    // 빈 commit은 다시 실행 목록도 지우지 않는다
    expect(history.undo()).toBe(true);
    expect(history.redoDepth()).toBe(1);
    history.beginTransaction('빈 작업').commit();
    expect(history.redoDepth()).toBe(1);
    expect(history.canRedo()).toBe(true);
  });
});

describe('트랜잭션 cancel·restore·snapshot', () => {
  it('cancel은 손댄 셀을 모두 스냅샷으로 되돌리고 기록을 남기지 않는다. restore 뒤에도 트랜잭션은 활성이고, 그 뒤 commit은 마지막 변경만 기록한다', () => {
    const doc = makeDoc({ l1: { f1: ['A..', '...'], f2: ['...', '..B'] } }, ['f1', 'f2']);
    const history = historyApi.create(doc);
    const sources: HistorySource[] = [];
    history.onChange((_change, source) => sources.push(source));

    // cancel
    const tx = history.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f1'), 1, 0, COLOR_B);
    bufferApi.set(tx.cel('l1', 'f1'), 2, 1, COLOR_C);
    bufferApi.set(tx.cel('l1', 'f2'), 0, 0, COLOR_C);
    tx.cancel();
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['A..', '...']);
    expect(toRows(celOf(doc, 'l1', 'f2'))).toEqual(['...', '..B']);
    expect(tx.isActive()).toBe(false);
    expect(history.activeTransaction()).toBeNull();
    expect(history.undoDepth()).toBe(0);
    expect(history.canUndo()).toBe(false);
    expect(sources).toEqual([]);
    expect(() => tx.cel('l1', 'f1')).toThrow(Error);
    // 끝난 트랜잭션의 cancel·restore·commit은 문서를 건드리지 않는다
    tx.cancel();
    tx.restore();
    expect(tx.commit()).toBeNull();

    // restore 뒤 commit
    const shape = history.beginTransaction('사각형');
    const c = shape.cel('l1', 'f1');
    bufferApi.set(c, 1, 0, COLOR_B);
    bufferApi.set(c, 1, 1, COLOR_B);
    shape.restore();
    expect(shape.isActive()).toBe(true);
    expect(history.activeTransaction()).toBe(shape);
    expect(toRows(c)).toEqual(['A..', '...']);
    bufferApi.set(c, 2, 1, COLOR_C);
    const cmd = shape.commit();
    expect(cmd?.change.regions).toEqual([{ layerId: 'l1', frameId: 'f1', rect: { x: 2, y: 1, w: 1, h: 1 } }]);
    expect(toRows(c)).toEqual(['A..', '..C']);
    expect(history.undoDepth()).toBe(1);
    expect(sources).toEqual(['commit']);
    // commit 뒤 restore·cancel은 기록한 변경을 문서에서 지우지 않는다
    shape.restore();
    shape.cancel();
    expect(toRows(c)).toEqual(['A..', '..C']);

    expect(history.undo()).toBe(true);
    expect(toRows(c)).toEqual(['A..', '...']);
    expect(history.redo()).toBe(true);
    expect(toRows(c)).toEqual(['A..', '..C']);
  });

  it('snapshot은 cel()을 처음 부른 시점의 사본이고, 아직 손대지 않은 셀이면 지금 사본을 떠 둔다', () => {
    const doc = makeDoc({ l1: { f1: ['A.', '..'], f2: ['.B', '..'] } }, ['f1', 'f2']);
    const history = historyApi.create(doc);
    const tx = history.beginTransaction('이동');

    // 손대기 전 snapshot을 먼저 부르는 경우(이동 도구)
    const early = tx.snapshot('l1', 'f1');
    expect(toRows(early)).toEqual(['A.', '..']);
    const c = tx.cel('l1', 'f1');
    expect(early).not.toBe(c);
    bufferApi.set(c, 1, 1, COLOR_C);
    expect(toRows(tx.snapshot('l1', 'f1'))).toEqual(['A.', '..']);
    expect(toRows(early)).toEqual(['A.', '..']);

    // cel()을 먼저 부르는 경우
    const c2 = tx.cel('l1', 'f2');
    bufferApi.set(c2, 0, 0, COLOR_A);
    expect(toRows(tx.snapshot('l1', 'f2'))).toEqual(['.B', '..']);

    tx.commit();
    expect(history.undo()).toBe(true);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['A.', '..']);
    expect(toRows(celOf(doc, 'l1', 'f2'))).toEqual(['.B', '..']);
  });

  it('없는 레이어·프레임을 cel()·snapshot()으로 부르면 Error를 던진다', () => {
    const doc = makeDoc({ l1: { f1: ['.'] } }, ['f1']);
    const history = historyApi.create(doc);
    const tx = history.beginTransaction('펜');
    expect(() => tx.cel('l9', 'f1')).toThrow(Error);
    expect(() => tx.cel('l1', 'f9')).toThrow(Error);
    expect(() => tx.snapshot('l9', 'f1')).toThrow(Error);
    expect(tx.isActive()).toBe(true);
  });
});

describe('히스토리 규칙', () => {
  it('undo 뒤 execute하면 canRedo가 false다', () => {
    const doc = makeDoc({ l1: { f1: ['.'] } }, ['f1']);
    const history = historyApi.create(doc);
    history.execute(renameCommand('test', 'one'));
    expect(history.undo()).toBe(true);
    expect(history.canRedo()).toBe(true);
    history.execute(renameCommand('test', 'two'));
    expect(history.canRedo()).toBe(false);
    expect(history.redoDepth()).toBe(0);
    expect(history.redo()).toBe(false);
    expect(doc.name).toBe('two');
  });

  it('undo 뒤 commit(push)해도 다시 실행 목록이 비워진다', () => {
    const doc = makeDoc({ l1: { f1: ['..'] } }, ['f1']);
    const history = historyApi.create(doc);
    history.execute(renameCommand('test', 'one'));
    history.undo();
    expect(history.canRedo()).toBe(true);
    const tx = history.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, COLOR_A);
    tx.commit();
    expect(history.canRedo()).toBe(false);

    history.undo();
    expect(history.canRedo()).toBe(true);
    history.push(renameCommand('test', 'test'));
    expect(history.canRedo()).toBe(false);
  });

  it('limit 3인 히스토리에 명령 5개를 execute하면 undoDepth 3이고 가장 오래된 두 개는 되돌릴 수 없다', () => {
    const doc = makeDoc({ l1: { f1: ['.'] } }, ['f1']);
    doc.name = 'n0';
    const history = historyApi.create(doc, 3);
    expect(history.limit).toBe(3);
    for (let i = 1; i <= 5; i++) history.execute(renameCommand(`n${i - 1}`, `n${i}`));
    expect(doc.name).toBe('n5');
    expect(history.undoDepth()).toBe(3);

    expect(history.undo()).toBe(true);
    expect(doc.name).toBe('n4');
    expect(history.undo()).toBe(true);
    expect(doc.name).toBe('n3');
    expect(history.undo()).toBe(true);
    expect(doc.name).toBe('n2');
    // n0→n1, n1→n2 기록은 버려졌다
    expect(history.undo()).toBe(false);
    expect(doc.name).toBe('n2');
    expect(history.canUndo()).toBe(false);
    expect(history.redoDepth()).toBe(3);
  });

  it('기본 limit은 HISTORY_LIMIT이고, 1 이상의 정수가 아니면 RangeError를 던진다', () => {
    const doc = makeDoc({ l1: { f1: ['.'] } }, ['f1']);
    const history = historyApi.create(doc);
    expect(history.limit).toBe(HISTORY_LIMIT);
    expect(history.doc).toBe(doc);
    expect(() => historyApi.create(doc, 0)).toThrow(RangeError);
    expect(() => historyApi.create(doc, 2.5)).toThrow(RangeError);
  });

  it('기록이 없으면 undo·redo가 false를 돌려주고 알리지 않는다. clear는 두 목록을 비운다', () => {
    const doc = makeDoc({ l1: { f1: ['.'] } }, ['f1']);
    const history = historyApi.create(doc);
    const sources: HistorySource[] = [];
    history.onChange((_change, source) => sources.push(source));
    expect(history.undo()).toBe(false);
    expect(history.redo()).toBe(false);
    expect(sources).toEqual([]);

    history.execute(renameCommand('test', 'a'));
    history.execute(renameCommand('a', 'b'));
    history.undo();
    expect(history.undoDepth()).toBe(1);
    expect(history.redoDepth()).toBe(1);
    history.clear();
    expect(history.undoDepth()).toBe(0);
    expect(history.redoDepth()).toBe(0);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
    expect(doc.name).toBe('a');
  });

  it("onChange 구독자는 작업 순서대로 source 'commit', 'execute', 'undo', 'redo' 알림을 받고, 구독 해제 뒤에는 받지 않는다", () => {
    const doc = makeDoc({ l1: { f1: ['..'] } }, ['f1']);
    const history = historyApi.create(doc);
    const first: [HistorySource, DocChange][] = [];
    const second: HistorySource[] = [];
    const off = history.onChange((change, source) => first.push([source, change]));
    history.onChange((_change, source) => second.push(source));

    const tx = history.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f1'), 1, 0, COLOR_A);
    const committed = tx.commit();
    const rename = renameCommand('test', 'x');
    history.execute(rename);
    history.undo();
    history.redo();

    expect(first.map(([source]) => source)).toEqual(['commit', 'execute', 'undo', 'redo']);
    expect(first[0][1]).toBe(committed?.change);
    expect(first[1][1]).toBe(rename.change);
    expect(first[2][1]).toBe(rename.change);
    expect(first[3][1]).toBe(rename.change);
    expect(second).toEqual(['commit', 'execute', 'undo', 'redo']);

    off();
    off();
    history.execute(renameCommand('x', 'y'));
    history.push(renameCommand('y', 'y'), 'execute');
    history.push(renameCommand('y', 'y'));
    expect(first).toHaveLength(4);
    expect(second).toEqual(['commit', 'execute', 'undo', 'redo', 'execute', 'execute', 'commit']);
  });

  it('트랜잭션이 활성일 때 undo()를 부르면 그 트랜잭션의 셀이 스냅샷으로 돌아간 뒤 직전 기록이 되돌려진다', () => {
    const doc = makeDoc({ l1: { f1: ['...'] }, l2: { f1: ['...'] } }, ['f1']);
    const history = historyApi.create(doc);

    const strokeA = history.beginTransaction('펜');
    bufferApi.set(strokeA.cel('l1', 'f1'), 0, 0, COLOR_A);
    strokeA.commit();
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['A..']);

    // 획 B 도중(스냅샷에는 획 A의 화소가 들어 있다)
    const strokeB = history.beginTransaction('펜');
    bufferApi.set(strokeB.cel('l1', 'f1'), 1, 0, COLOR_B);
    bufferApi.set(strokeB.cel('l1', 'f1'), 0, 0, COLOR_C);
    bufferApi.set(strokeB.cel('l2', 'f1'), 2, 0, COLOR_B);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['CB.']);

    const seen: string[][] = [];
    history.onChange(() => seen.push(toRows(celOf(doc, 'l1', 'f1'))));
    expect(history.undo()).toBe(true);
    // 순서가 거꾸로면(기록 되돌리기 → 스냅샷 복원) 획 A의 화소가 다시 살아난다
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['...']);
    expect(toRows(celOf(doc, 'l2', 'f1'))).toEqual(['...']);
    expect(seen).toEqual([['...']]);
    expect(strokeB.isActive()).toBe(false);
    expect(history.activeTransaction()).toBeNull();
    expect(history.undoDepth()).toBe(0);
    expect(history.redoDepth()).toBe(1);
    expect(() => strokeB.cel('l1', 'f1')).toThrow(Error);
    expect(strokeB.commit()).toBeNull();

    expect(history.redo()).toBe(true);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['A..']);
    expect(toRows(celOf(doc, 'l2', 'f1'))).toEqual(['...']);
  });

  it('트랜잭션이 활성일 때 execute·redo·beginTransaction을 부르면 먼저 그 트랜잭션을 취소한다', () => {
    const doc = makeDoc({ l1: { f1: ['..'] } }, ['f1']);
    const history = historyApi.create(doc);

    const t1 = history.beginTransaction('펜');
    bufferApi.set(t1.cel('l1', 'f1'), 0, 0, COLOR_A);
    history.execute(renameCommand('test', 'x'));
    expect(t1.isActive()).toBe(false);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['..']);
    expect(history.undoDepth()).toBe(1);

    const t2 = history.beginTransaction('펜');
    bufferApi.set(t2.cel('l1', 'f1'), 1, 0, COLOR_B);
    const t3 = history.beginTransaction('펜');
    expect(t2.isActive()).toBe(false);
    expect(t3.isActive()).toBe(true);
    expect(history.activeTransaction()).toBe(t3);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['..']);

    history.undo();
    expect(doc.name).toBe('test');
    const t4 = history.beginTransaction('펜');
    bufferApi.set(t4.cel('l1', 'f1'), 1, 0, COLOR_C);
    expect(history.redo()).toBe(true);
    expect(t4.isActive()).toBe(false);
    expect(toRows(celOf(doc, 'l1', 'f1'))).toEqual(['..']);
    expect(doc.name).toBe('x');
    expect(history.undoDepth()).toBe(1);
  });
});
