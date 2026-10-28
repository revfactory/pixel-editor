// QA 확인용 테스트(core-commands-store 1회차). 소스를 고치지 않고 판정 근거만 만든다.
import { describe, expect, it } from 'vitest';
import { bufferApi } from '../../src/core/buffer';
import { commandsApi } from '../../src/core/commands';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import type { Command, EditorStore, PixelDocument, RGBA, StoreChange } from '../../src/core/types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 문서 요약: 프레임 순서, 레이어 순서·속성, 셀마다 해시, 셀 Map의 키 집합 */
function summary(doc: PixelDocument): string {
  return JSON.stringify({
    name: doc.name,
    palette: doc.palette.map((c) => [c.r, c.g, c.b, c.a]),
    frames: doc.frames.map((f) => [f.id, f.duration]),
    layers: doc.layers.map((l) => ({
      id: l.id,
      name: l.name,
      visible: l.visible,
      opacity: l.opacity,
      keys: [...l.cels.keys()].sort(),
      cels: doc.frames.map((f) => {
        const c = l.cels.get(f.id);
        return c === undefined ? '없음' : bufferApi.hash(c);
      }),
    })),
  });
}

function checkStateInvariants(store: EditorStore, label: string): void {
  const s = store.getState();
  const d = s.doc;
  expect(documentApi.validate(d), `${label} validate`).toEqual([]);
  expect(documentApi.layerIndex(d, s.activeLayerId), `${label} activeLayerId ${s.activeLayerId}`).toBeGreaterThanOrEqual(0);
  expect(s.activeFrame, `${label} activeFrame`).toBeGreaterThanOrEqual(0);
  expect(s.activeFrame, `${label} activeFrame`).toBeLessThan(d.frames.length);
  expect(Number.isInteger(s.activeFrame), `${label} activeFrame int`).toBe(true);
}

const COLORS: readonly RGBA[] = [
  { r: 8, g: 8, b: 8, a: 255 },
  { r: 8, g: 248, b: 248, a: 255 },
  { r: 200, g: 8, b: 248, a: 255 },
  { r: 248, g: 216, b: 8, a: 255 },
];

describe('QA probe: 히스토리에 섞인 구조 명령·화소 트랜잭션의 실행 취소·다시 실행 일치', () => {
  for (let seed = 1; seed <= 40; seed++) {
    it(`seed ${seed}: 실행 취소·다시 실행 뒤 문서 요약이 그 시점 기록과 같고 저장소 불변 조건이 유지된다`, () => {
      const rnd = mulberry32(seed);
      const pick = (n: number): number => Math.floor(rnd() * n);
      const doc = documentApi.create({ width: 4, height: 3 });
      const store = storeApi.create(doc);
      const notes: StoreChange[] = [];
      store.subscribe((c) => notes.push(c));

      const timeline: string[] = [summary(doc)];
      let pos = 0;
      let expectedRevision = 0;

      const run = (cmd: Command | null): void => {
        if (cmd === null) return;
        store.history.execute(cmd);
        expectedRevision++;
        timeline.length = pos + 1;
        timeline.push(summary(doc));
        pos++;
      };

      for (let step = 0; step < 150; step++) {
        const label = `seed ${seed} step ${step}`;
        const s = store.getState();
        const op = pick(14);
        try {
          switch (op) {
            case 0:
              run(commandsApi.addLayer(doc, pick(doc.layers.length + 2)));
              break;
            case 1:
              run(commandsApi.removeLayer(doc, doc.layers[pick(doc.layers.length)].id));
              break;
            case 2:
              run(commandsApi.moveLayer(doc, doc.layers[pick(doc.layers.length)].id, pick(doc.layers.length + 1)));
              break;
            case 3:
              run(commandsApi.addFrame(doc, pick(doc.frames.length + 2), 10 + pick(300)));
              break;
            case 4:
              run(commandsApi.duplicateFrame(doc, pick(doc.frames.length)));
              break;
            case 5:
              run(commandsApi.removeFrame(doc, pick(doc.frames.length)));
              break;
            case 6:
              run(commandsApi.moveFrame(doc, pick(doc.frames.length), pick(doc.frames.length + 1)));
              break;
            case 7:
              run(
                commandsApi.setLayerProps(doc, doc.layers[pick(doc.layers.length)].id, {
                  visible: rnd() < 0.5,
                  opacity: Math.round(rnd() * 10) / 10,
                }),
              );
              break;
            case 8: {
              // 획: 활성 레이어 × 임의 프레임에 화소 몇 개
              const tx = store.history.beginTransaction('펜');
              const frame = doc.frames[pick(doc.frames.length)];
              const cel = tx.cel(s.activeLayerId, frame.id);
              for (let k = 0; k < 3; k++) bufferApi.set(cel, pick(4), pick(3), COLORS[pick(COLORS.length)]);
              store.notifyLivePixels();
              const cmd = tx.commit();
              if (cmd !== null) {
                expectedRevision++;
                timeline.length = pos + 1;
                timeline.push(summary(doc));
                pos++;
              } else {
                expect(summary(doc), `${label} 빈 획`).toBe(timeline[pos]);
              }
              break;
            }
            case 9: {
              // 획 도중 구조 명령: 진행 중 획은 취소되고 명령만 기록된다
              const tx = store.history.beginTransaction('펜');
              const frame = doc.frames[pick(doc.frames.length)];
              bufferApi.set(tx.cel(s.activeLayerId, frame.id), pick(4), pick(3), COLORS[pick(COLORS.length)]);
              const cmd = commandsApi.addFrame(doc, pick(doc.frames.length + 1));
              store.history.execute(cmd);
              expect(tx.isActive(), `${label} tx 취소`).toBe(false);
              // 기대값: 직전 기록 상태에 프레임만 하나 늘어난 것. 화소는 취소되어야 한다
              cmd.revert(doc);
              expect(summary(doc), `${label} 획 취소 뒤 문서`).toBe(timeline[pos]);
              cmd.apply(doc);
              expectedRevision++;
              timeline.length = pos + 1;
              timeline.push(summary(doc));
              pos++;
              break;
            }
            case 10:
            case 11: {
              const ok = store.history.undo();
              if (ok) {
                pos--;
                expectedRevision++;
                expect(summary(doc), `${label} undo`).toBe(timeline[pos]);
              } else {
                expect(pos, `${label} undo 불가`).toBe(0);
              }
              break;
            }
            case 12: {
              const ok = store.history.redo();
              if (ok) {
                pos++;
                expectedRevision++;
                expect(summary(doc), `${label} redo`).toBe(timeline[pos]);
              } else {
                expect(pos, `${label} redo 불가`).toBe(timeline.length - 1);
              }
              break;
            }
            case 13:
              store.set({ activeLayerId: doc.layers[pick(doc.layers.length)].id, activeFrame: pick(doc.frames.length + 2) });
              break;
          }
        } catch (err) {
          throw new Error(`${label} op ${op}: ${String(err)}`);
        }
        checkStateInvariants(store, label);
        expect(store.getState().revision, `${label} revision`).toBe(expectedRevision);
      }

      // 끝까지 되돌리면 처음 문서, 끝까지 다시 실행하면 마지막 기록
      while (store.history.undo()) pos--;
      expect(pos).toBe(0);
      expect(summary(doc)).toBe(timeline[0]);
      while (store.history.redo()) pos++;
      expect(summary(doc)).toBe(timeline[timeline.length - 1]);
      checkStateInvariants(store, `seed ${seed} 끝`);
      expect(notes.length).toBeGreaterThan(0);
    });
  }
});

describe('QA probe: 명령이 만든 시점 값을 붙잡는지', () => {
  it('addLayer는 다시 실행해도 같은 레이어 객체(같은 id·같은 셀)를 넣는다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const store = storeApi.create(doc);
    store.history.execute(commandsApi.addLayer(doc, 1, '외곽선'));
    const added = doc.layers[1];
    const cel = added.cels.get('f1');
    store.history.undo();
    store.history.redo();
    expect(doc.layers[1]).toBe(added);
    expect(doc.layers[1].id).toBe('l2');
    expect(doc.layers[1].cels.get('f1')).toBe(cel);
  });

  it('addLayer 명령을 만든 뒤 apply 전에 다른 레이어가 생겨도 만든 시점의 id를 쓴다(만든 즉시 실행 규칙 확인)', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const cmd = commandsApi.addLayer(doc, 1, 'A');
    // 같은 시점에 만든 두 번째 명령은 같은 id를 받는다: 두 개를 함께 apply하면 Error로 막는지 확인
    const cmd2 = commandsApi.addLayer(doc, 1, 'B');
    cmd.apply(doc);
    expect(() => cmd2.apply(doc)).toThrow(Error);
    expect(doc.layers.map((l) => l.id)).toEqual(['l1', 'l2']);
  });

  it('removeFrame 되돌리기 뒤 이어지는 화소 기록을 다시 실행하면 같은 셀에 적용된다', () => {
    const doc = documentApi.create({ width: 2, height: 1 });
    const store = storeApi.create(doc);
    store.history.execute(commandsApi.duplicateFrame(doc, 0));
    const tx = store.history.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f2'), 1, 0, COLORS[1]);
    tx.commit();
    store.history.execute(commandsApi.removeFrame(doc, 1)!);
    expect(doc.frames.map((f) => f.id)).toEqual(['f1']);
    store.history.undo(); // 프레임 복귀
    store.history.undo(); // 화소 되돌림
    expect(bufferApi.isEmpty(documentApi.getCel(doc, 'l1', 'f2'))).toBe(true);
    store.history.redo();
    expect(bufferApi.get(documentApi.getCel(doc, 'l1', 'f2'), 1, 0)).toEqual(COLORS[1]);
    expect(documentApi.validate(doc)).toEqual([]);
  });
});

describe('QA probe: 저장소 알림 세부', () => {
  it('활성 레이어를 지우는 실행 알림의 keys에 activeLayerId가 있고, 알림을 받을 때 상태는 이미 갱신되어 있다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const store = storeApi.create(doc);
    store.history.execute(commandsApi.addLayer(doc, 1));
    store.set({ activeLayerId: 'l2' });
    let seenActive = '';
    let keys: string[] = [];
    store.subscribe((c) => {
      seenActive = store.getState().activeLayerId;
      keys = [...c.keys];
    });
    store.history.execute(commandsApi.removeLayer(doc, 'l2')!);
    expect(seenActive).toBe('l1');
    expect(keys).toContain('activeLayerId');
    expect(keys).toContain('doc');
  });

  it('알림 안에서 history.execute를 다시 불러도 revision이 알림마다 1씩 늘고 두 알림 모두 전달된다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const store = storeApi.create(doc);
    const revs: number[] = [];
    let once = false;
    store.subscribe(() => {
      if (!once) {
        once = true;
        store.history.execute(commandsApi.rename(doc, 'inner')!);
      }
    });
    store.subscribe(() => revs.push(store.getState().revision));
    store.history.execute(commandsApi.rename(doc, 'outer')!);
    expect(store.getState().revision).toBe(2);
    expect(revs).toHaveLength(2);
    expect(store.history.undoDepth()).toBe(2);
  });

  it('replaceDocument 알림의 keys는 doc·revision·dirty와 실제로 바뀐 키다. 같은 activeLayerId면 넣지 않는다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const store = storeApi.create(doc);
    const got: StoreChange[] = [];
    store.subscribe((c) => got.push(c));
    store.replaceDocument(documentApi.create({ width: 3, height: 3 }));
    expect([...got[0].keys].sort()).toEqual(['dirty', 'doc', 'revision']);
    expect(store.getState().revision).toBe(1);
  });

  it('replaceDocument 뒤 새 문서에서 활성 레이어를 지우면 새 문서 기준 인덱스로 고른다', () => {
    const store = storeApi.create(documentApi.create({ width: 2, height: 2 }));
    const next = documentApi.create({ width: 2, height: 2 });
    commandsApi.addLayer(next, 1).apply(next);
    commandsApi.addLayer(next, 2).apply(next);
    store.replaceDocument(next);
    expect(store.getState().activeLayerId).toBe('l3');
    store.set({ activeLayerId: 'l2' });
    store.history.execute(commandsApi.removeLayer(next, 'l2')!);
    expect(store.getState().activeLayerId).toBe('l3');
  });

  it('set의 activeFrame이 소수·NaN이면 정수 인덱스로 맞춘다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    commandsApi.addFrame(doc, 1).apply(doc);
    commandsApi.addFrame(doc, 2).apply(doc);
    const store = storeApi.create(doc);
    store.set({ activeFrame: 1.7 });
    expect(store.getState().activeFrame).toBe(1);
    store.set({ activeFrame: Number.NaN });
    expect(store.getState().activeFrame).toBe(0);
  });

  it('구독자가 예외를 던지면 history.execute도 예외를 던지지만 기록과 상태는 이미 반영되어 있다', () => {
    const doc = documentApi.create({ width: 2, height: 2 });
    const store = storeApi.create(doc);
    store.subscribe(() => {
      throw new Error('패널 오류');
    });
    expect(() => store.history.execute(commandsApi.rename(doc, 'x')!)).toThrow('패널 오류');
    expect(store.history.undoDepth()).toBe(1);
    expect(store.getState().revision).toBe(1);
    expect(doc.name).toBe('x');
  });
});
