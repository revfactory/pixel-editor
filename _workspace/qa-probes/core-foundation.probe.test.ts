// QA 확인용 테스트(core-foundation 1회차). 소스를 고치지 않고 수용 기준과 계약 경계 동작을 직접 확인한다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bufferApi } from '../../src/core/buffer';
import { colorApi } from '../../src/core/color';
import { historyApi } from '../../src/core/history';
import { TRANSPARENT } from '../../src/core/types';
import type { Cel, Command, HistorySource, PixelBuffer, PixelDocument, RGBA } from '../../src/core/types';

const A: RGBA = { r: 255, g: 0, b: 0, a: 255 };
const B: RGBA = { r: 0, g: 0, b: 255, a: 255 };

function doc1(w: number, h: number, layers: string[] = ['l1'], frames: string[] = ['f1']): PixelDocument {
  return {
    name: 'p',
    width: w,
    height: h,
    palette: [],
    layers: layers.map((id) => ({
      id,
      name: id,
      visible: true,
      opacity: 1,
      cels: new Map<string, Cel>(frames.map((f) => [f, bufferApi.create(w, h)])),
    })),
    frames: frames.map((id) => ({ id, duration: 100 })),
    tags: [],
  };
}
const cel = (d: PixelDocument, l: string, f: string): Cel => d.layers.find((x) => x.id === l)!.cels.get(f)!;

describe('색 변환 독립 확인', () => {
  it('수용 기준 값 그대로', () => {
    expect(colorApi.parseHex('#0F8')).toEqual({ r: 0, g: 255, b: 136, a: 255 });
    expect(colorApi.parseHex('#08F8F8')).toEqual({ r: 8, g: 248, b: 248, a: 255 });
    expect(colorApi.parseHex('#08f8f880')?.a).toBe(128);
    expect(colorApi.parseHex('08f8f8')).toBeNull();
    expect(colorApi.parseHex('#12345')).toBeNull();
    expect(colorApi.parseHex('#gg0000')).toBeNull();
    expect(colorApi.toHex({ r: 8, g: 248, b: 248, a: 255 })).toBe('#08f8f8');
    expect(colorApi.toHex({ r: 8, g: 248, b: 248, a: 128 })).toBe('#08f8f880');
  });
  it('DEFAULT 팔레트 색 문자열 왕복과 4자리(#RGBA)·전각 문자 거부', () => {
    for (const hex of ['#080808', '#08f8f8', '#c808f8', '#081818']) {
      expect(colorApi.toHex(colorApi.parseHex(hex)!)).toBe(hex);
    }
    expect(colorApi.parseHex('#0f8f')).toBeNull();
    expect(colorApi.parseHex('＃0f8')).toBeNull();
    expect(colorApi.parseHex('#０f8')).toBeNull();
  });
});

describe('버퍼 독립 확인', () => {
  it('get 범위 밖 값은 TRANSPARENT와 같은 값', () => {
    const b = bufferApi.create(3, 2);
    expect(bufferApi.get(b, -1, 0)).toEqual(TRANSPARENT);
    expect(bufferApi.get(b, 3, 0)).toEqual(TRANSPARENT);
  });
  it('hash: Python으로 따로 계산한 300×2 난수 버퍼 값(너비 둘째 바이트 0x01 포함)과 같다', () => {
    const j = JSON.parse(readFileSync('_workspace/qa-probes/core-foundation.rand300x2.json', 'utf8')) as {
      w: number;
      h: number;
      data: number[];
      hash: string;
    };
    const b: PixelBuffer = { width: j.w, height: j.h, data: new Uint8ClampedArray(j.data) };
    expect(bufferApi.hash(b)).toBe(j.hash);
    expect(bufferApi.hash(bufferApi.create(1, 2))).toBe('dc267726');
    expect(bufferApi.hash(bufferApi.create(2, 1))).toBe('fe93ad56');
  });
  it('같은 ArrayBuffer의 다른 구간(subarray)끼리 겹쳐 paste해도 원본 기준으로 복사한다', () => {
    const raw = new Uint8ClampedArray(4 * 4);
    raw.set([1, 1, 1, 255, 2, 2, 2, 255, 3, 3, 3, 255, 0, 0, 0, 0]);
    const whole: PixelBuffer = { width: 4, height: 1, data: raw };
    const left: PixelBuffer = { width: 3, height: 1, data: raw.subarray(0, 12) };
    bufferApi.paste(whole, left, 1, 0, 'replace');
    expect(Array.from(raw)).toEqual([1, 1, 1, 255, 1, 1, 1, 255, 2, 2, 2, 255, 3, 3, 3, 255]);
  });
  it('diffRect: 왼쪽 위·오른쪽 아래 끝 화소만 달라도 전체를 덮는다', () => {
    const a = bufferApi.create(5, 4);
    const b = bufferApi.clone(a);
    bufferApi.set(b, 0, 3, A);
    bufferApi.set(b, 4, 0, A);
    expect(bufferApi.diffRect(a, b)).toEqual({ x: 0, y: 0, w: 5, h: 4 });
  });
});

describe('히스토리 독립 확인', () => {
  it('명령의 apply·revert를 번갈아 여러 번 불러도 같은 결과(계약 Command 주석)', () => {
    const d = doc1(4, 3);
    const h = historyApi.create(d);
    const tx = h.beginTransaction('펜');
    const c = tx.cel('l1', 'f1');
    bufferApi.set(c, 1, 1, A);
    bufferApi.set(c, 3, 2, B);
    const cmd = tx.commit()!;
    const after = bufferApi.clone(c);
    const before = bufferApi.create(4, 3);
    for (let i = 0; i < 3; i++) {
      cmd.revert(d);
      expect(bufferApi.equals(c, before)).toBe(true);
      cmd.apply(d);
      expect(bufferApi.equals(c, after)).toBe(true);
    }
  });

  it('limit 3, 5개 execute 뒤 undo는 3번만 되고 redo 3번 뒤 같은 상태', () => {
    const d = doc1(1, 1);
    const h = historyApi.create(d, 3);
    const log: string[] = [];
    const mk = (n: number): Command => ({
      label: `c${n}`,
      change: { kinds: ['meta'] },
      apply: () => log.push(`+${n}`),
      revert: () => log.push(`-${n}`),
    });
    for (let i = 1; i <= 5; i++) h.execute(mk(i));
    let undos = 0;
    while (h.undo()) undos++;
    expect(undos).toBe(3);
    expect(log.slice(5)).toEqual(['-5', '-4', '-3']);
    while (h.redo());
    expect(log.slice(8)).toEqual(['+3', '+4', '+5']);
    expect(h.undoDepth()).toBe(3);
  });

  it('활성 트랜잭션 + 빈 기록에서 undo: 셀은 되돌아가지만 false이고 알림이 없다(소비자 처리 필요 확인)', () => {
    const d = doc1(2, 1);
    const h = historyApi.create(d);
    const seen: HistorySource[] = [];
    h.onChange((_c, s) => seen.push(s));
    const tx = h.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, A);
    expect(h.undo()).toBe(false);
    expect(tx.isActive()).toBe(false);
    expect(bufferApi.get(cel(d, 'l1', 'f1'), 0, 0)).toEqual(TRANSPARENT);
    expect(seen).toEqual([]);
  });

  it('snapshot()이 돌려준 객체를 고치면 트랜잭션 내부 스냅샷이 바뀐다(읽기 전용 약속 확인)', () => {
    const d = doc1(2, 1);
    const h = historyApi.create(d);
    const tx = h.beginTransaction('펜');
    const c = tx.cel('l1', 'f1');
    const s1 = tx.snapshot('l1', 'f1');
    expect(tx.snapshot('l1', 'f1')).toBe(s1);
    bufferApi.set(s1, 1, 0, B);
    tx.restore();
    // 내부 스냅샷을 그대로 내주므로 restore가 고친 스냅샷 값을 셀에 쓴다
    expect(bufferApi.get(c, 1, 0)).toEqual(B);
    tx.cancel();
  });

  it('여러 셀 트랜잭션 도중 execute로 레이어를 지우는 명령이 와도 먼저 cancel로 셀이 복원된다', () => {
    const d = doc1(2, 1, ['l1', 'l2']);
    const h = historyApi.create(d);
    const tx = h.beginTransaction('펜');
    const c2 = tx.cel('l2', 'f1');
    bufferApi.set(c2, 1, 0, A);
    let removed: unknown = null;
    h.execute({
      label: 'remove l2',
      change: { kinds: ['layers'] },
      apply(doc) {
        // 지우는 시점의 셀 내용이 이미 스냅샷으로 돌아와 있어야 한다
        removed = bufferApi.get(cel(doc, 'l2', 'f1'), 1, 0);
        doc.layers = doc.layers.filter((l) => l.id !== 'l2');
      },
      revert() {},
    });
    expect(removed).toEqual(TRANSPARENT);
    expect(tx.isActive()).toBe(false);
  });

  it('commit 중 구독자 예외: 기록은 남고 다른 구독자도 알림을 받는다', () => {
    const d = doc1(1, 1);
    const h = historyApi.create(d);
    const got: HistorySource[] = [];
    h.onChange(() => {
      throw new Error('x');
    });
    h.onChange((_c, s) => got.push(s));
    const tx = h.beginTransaction('펜');
    bufferApi.set(tx.cel('l1', 'f1'), 0, 0, A);
    expect(() => tx.commit()).toThrow('x');
    expect(got).toEqual(['commit']);
    expect(h.undoDepth()).toBe(1);
  });
});

// 변형 시험에서 살아남은 두 변형(C3: '#' 검사 제거, B2: scale 정수 검사 제거)을 가르는 입력으로 실제 구현을 확인한다
describe('변형 시험 보완', () => {
  it("'#' 없이 앞 글자를 떼면 유효해지는 문자열도 null이다", () => {
    expect(colorApi.parseHex('0123')).toBeNull();
    expect(colorApi.parseHex('1234567')).toBeNull();
    expect(colorApi.parseHex('x08f8f8ff')).toBeNull();
  });
  it('결과 크기가 정수가 되는 소수 배율(2×2, 1.5)도 RangeError다', () => {
    expect(() => bufferApi.scaleNearest(bufferApi.create(2, 2), 1.5)).toThrow(RangeError);
  });
});
