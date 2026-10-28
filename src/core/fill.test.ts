import { describe, expect, it } from 'vitest';
import { fillApi } from './fill';
import type { FillMode, PixelBuffer, RGBA, Rect } from './types';

// ASCII 격자 도우미: 문자마다 범례 색을 정해 버퍼를 만들고, 결과 버퍼를 다시 문자열 행으로 바꿔 비교한다.
// 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다).
type Legend = Readonly<Record<string, RGBA>>;

const LEGEND: Legend = {
  '.': { r: 240, g: 240, b: 240, a: 255 },
  '#': { r: 40, g: 40, b: 40, a: 255 },
  r: { r: 200, g: 30, b: 30, a: 255 },
  g: { r: 30, g: 200, b: 30, a: 255 },
  t: { r: 0, g: 0, b: 0, a: 0 },
  // 한 단계씩만 다른 색
  a: { r: 8, g: 8, b: 8, a: 255 },
  b: { r: 8, g: 8, b: 9, a: 255 },
  R: { r: 9, g: 8, b: 8, a: 255 },
  G: { r: 8, g: 9, b: 8, a: 255 },
  A: { r: 8, g: 8, b: 8, a: 254 },
};

function grid(rows: readonly string[], legend: Legend = LEGEND): PixelBuffer {
  const height = rows.length;
  const width = height > 0 ? rows[0].length : 0;
  const data = new Uint8ClampedArray(width * height * 4);
  rows.forEach((row, y) => {
    if (row.length !== width) throw new Error(`행 ${y}의 길이가 ${width}가 아니다`);
    for (let x = 0; x < width; x++) {
      const c = legend[row[x]];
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

/** 범례 색과 RGBA가 정확히 같은 문자로 바꾼다. 범례에 없는 색은 '?' */
function toRows(buf: PixelBuffer, legend: Legend = LEGEND): string[] {
  const entries = Object.entries(legend);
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

function solid(width: number, height: number, c: RGBA): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = c.r;
    data[i + 1] = c.g;
    data[i + 2] = c.b;
    data[i + 3] = c.a;
  }
  return { width, height, data };
}

function countColor(buf: PixelBuffer, c: RGBA): number {
  let n = 0;
  const d = buf.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] === c.r && d[i + 1] === c.g && d[i + 2] === c.b && d[i + 3] === c.a) n++;
  }
  return n;
}

const RED = LEGEND.r;
const MODES: readonly FillMode[] = ['contiguous', 'global'];

// 벽(#)으로 나뉜 세 영역:
//  왼쪽 위(x0~2, y0~1), 오른쪽 위(x4~6, y0~1), 아래(가운데 틈 (3,2)와 맨 아래 줄).
//  왼쪽 위 (2,1)과 틈 (3,2)는 대각선으로만 이어진다. 오른쪽 위 (4,1)과 틈 (3,2)도 대각선으로만 이어진다.
const WALLED = ['...#...', '...#...', '###.###', '.......'];

describe('fillApi.fill 연속 채우기', () => {
  it('벽으로 나뉜 두 영역이 있는 격자에서 연속 채우기는 시작 화소가 있는 영역만 칠하고, 대각선으로만 이어진 화소는 칠하지 않는다', () => {
    const buf = grid(WALLED);
    const dirty = fillApi.fill(buf, { x: 0, y: 0 }, RED, { mode: 'contiguous', clip: null });
    expect(toRows(buf)).toEqual(['rrr#...', 'rrr#...', '###.###', '.......']);
    expect(dirty).toEqual({ x: 0, y: 0, w: 3, h: 2 });
  });

  it('벽으로 나뉜 두 영역이 있는 격자에서 연속 채우기는 시작 화소가 있는 영역만 칠하고, 대각선으로만 이어진 화소는 칠하지 않는다(틈에서 시작)', () => {
    const buf = grid(WALLED);
    const dirty = fillApi.fill(buf, { x: 5, y: 3 }, RED, { mode: 'contiguous', clip: null });
    expect(toRows(buf)).toEqual(['...#...', '...#...', '###r###', 'rrrrrrr']);
    expect(dirty).toEqual({ x: 0, y: 2, w: 7, h: 2 });
  });

  it('벽으로 나뉜 두 영역이 있는 격자에서 연속 채우기는 시작 화소가 있는 영역만 칠하고, 대각선으로만 이어진 화소는 칠하지 않는다(2×2 대각선)', () => {
    const buf = grid(['.#', '#.']);
    const dirty = fillApi.fill(buf, { x: 0, y: 0 }, RED, { mode: 'contiguous', clip: null });
    expect(toRows(buf)).toEqual(['r#', '#.']);
    expect(dirty).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('연속 채우기는 위아래로 꺾여 되돌아가는 오목한 영역도 빠짐없이 칠한다', () => {
    const buf = grid(['.#.#.#.', '.#.#.#.', '.......', '#.#.#.#', '#.#.#.#']);
    const dirty = fillApi.fill(buf, { x: 3, y: 4 }, RED, { mode: 'contiguous', clip: null });
    expect(toRows(buf)).toEqual(['r#r#r#r', 'r#r#r#r', 'rrrrrrr', '#r#r#r#', '#r#r#r#']);
    expect(dirty).toEqual({ x: 0, y: 0, w: 7, h: 5 });
  });

  it('1×1 문서와 빈(투명) 셀도 칠한다', () => {
    const one = grid(['t']);
    expect(fillApi.fill(one, { x: 0, y: 0 }, RED, { mode: 'contiguous', clip: null })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(toRows(one)).toEqual(['r']);

    const empty = grid(['ttt', 'ttt']);
    expect(fillApi.fill(empty, { x: 2, y: 1 }, RED, { mode: 'contiguous', clip: null })).toEqual({ x: 0, y: 0, w: 3, h: 2 });
    expect(toRows(empty)).toEqual(['rrr', 'rrr']);
  });

  it('불투명 영역을 투명색으로 채우면 그 영역만 투명이 된다(지우개 채우기)', () => {
    const buf = grid(['rr.', 'r..', '...']);
    fillApi.fill(buf, { x: 0, y: 0 }, LEGEND.t, { mode: 'contiguous', clip: null });
    expect(toRows(buf)).toEqual(['tt.', 't..', '...']);
  });
});

describe('fillApi.fill 전역 채우기', () => {
  it('전역 채우기는 서로 떨어진 같은 색 영역을 모두 칠한다', () => {
    const buf = grid(['...#.g.', '...#...', '###.###', '..g....']);
    const dirty = fillApi.fill(buf, { x: 0, y: 0 }, RED, { mode: 'global', clip: null });
    expect(toRows(buf)).toEqual(['rrr#rgr', 'rrr#rrr', '###r###', 'rrgrrrr']);
    expect(dirty).toEqual({ x: 0, y: 0, w: 7, h: 4 });
  });

  it('전역 채우기는 서로 떨어진 같은 색 영역을 모두 칠한다(떨어진 섬 두 개만 있는 경우 경계 상자)', () => {
    const buf = grid(['g....', '.....', '....g']);
    const dirty = fillApi.fill(buf, { x: 4, y: 2 }, RED, { mode: 'global', clip: null });
    expect(toRows(buf)).toEqual(['r....', '.....', '....r']);
    expect(dirty).toEqual({ x: 0, y: 0, w: 5, h: 3 });
  });
});

describe('fillApi.fill 같은 색·색 비교', () => {
  it('시작 화소 색과 칠할 색이 같으면 null을 돌려주고 버퍼가 바뀌지 않는다', () => {
    for (const mode of MODES) {
      const buf = grid(['rr.', 'r#.', '...']);
      const before = Uint8ClampedArray.from(buf.data);
      expect(fillApi.fill(buf, { x: 0, y: 0 }, RED, { mode, clip: null })).toBeNull();
      expect(buf.data).toEqual(before);
    }
  });

  it('시작 화소 색과 칠할 색이 같으면 null을 돌려주고 버퍼가 바뀌지 않는다(투명 셀에 투명색)', () => {
    const buf = grid(['tt', 'tt']);
    const before = Uint8ClampedArray.from(buf.data);
    expect(fillApi.fill(buf, { x: 1, y: 1 }, { r: 0, g: 0, b: 0, a: 0 }, { mode: 'contiguous', clip: null })).toBeNull();
    expect(buf.data).toEqual(before);
  });

  it('(8,8,8,255) 영역과 (8,8,9,255) 영역이 맞닿은 격자에서 (8,8,8,255) 영역을 채우면 (8,8,9,255) 영역으로 번지지 않는다', () => {
    const rows = ['aaabbb', 'aaabbb', 'aabbbb'];
    const contiguous = grid(rows);
    fillApi.fill(contiguous, { x: 0, y: 0 }, RED, { mode: 'contiguous', clip: null });
    expect(toRows(contiguous)).toEqual(['rrrbbb', 'rrrbbb', 'rrbbbb']);

    const global = grid(rows);
    fillApi.fill(global, { x: 0, y: 0 }, RED, { mode: 'global', clip: null });
    expect(toRows(global)).toEqual(['rrrbbb', 'rrrbbb', 'rrbbbb']);
  });

  it('(8,8,8,255) 영역과 (8,8,9,255) 영역이 맞닿은 격자에서 (8,8,8,255) 영역을 채우면 (8,8,9,255) 영역으로 번지지 않는다(R·G·A 채널 한 단계 차이도 같다)', () => {
    const buf = grid(['RaG', 'aaa', 'AaA']);
    fillApi.fill(buf, { x: 1, y: 1 }, RED, { mode: 'contiguous', clip: null });
    expect(toRows(buf)).toEqual(['RrG', 'rrr', 'ArA']);
  });
});

describe('fillApi.fill clip', () => {
  it('clip이 있으면 clip 안만 칠하고, 시작점이 clip 밖이면 null이다', () => {
    const clip = { x: 1, y: 1, w: 3, h: 2 };
    const contiguous = grid(['.....', '.....', '.....', '.....']);
    expect(fillApi.fill(contiguous, { x: 2, y: 1 }, RED, { mode: 'contiguous', clip })).toEqual(clip);
    expect(toRows(contiguous)).toEqual(['.....', '.rrr.', '.rrr.', '.....']);

    const global = grid(['.....', '.....', '.....', '.....']);
    expect(fillApi.fill(global, { x: 3, y: 2 }, RED, { mode: 'global', clip })).toEqual(clip);
    expect(toRows(global)).toEqual(['.....', '.rrr.', '.rrr.', '.....']);

    for (const mode of MODES) {
      const outside = grid(['.....', '.....', '.....', '.....']);
      const before = Uint8ClampedArray.from(outside.data);
      expect(fillApi.fill(outside, { x: 0, y: 0 }, RED, { mode, clip })).toBeNull();
      expect(fillApi.fill(outside, { x: 4, y: 3 }, RED, { mode, clip })).toBeNull();
      expect(outside.data).toEqual(before);
    }
  });

  it('clip이 있으면 clip 안만 칠하고, 시작점이 clip 밖이면 null이다(clip 밖으로 돌아가는 길로는 번지지 않는다)', () => {
    // 맨 위 줄(clip 밖)로는 왼쪽과 오른쪽이 이어지지만, clip 안에서는 벽으로 나뉜다
    const rows = ['.....', '..#..', '..#..'];
    const clipped = grid(rows);
    const dirty = fillApi.fill(clipped, { x: 0, y: 1 }, RED, { mode: 'contiguous', clip: { x: 0, y: 1, w: 5, h: 2 } });
    expect(toRows(clipped)).toEqual(['.....', 'rr#..', 'rr#..']);
    expect(dirty).toEqual({ x: 0, y: 1, w: 2, h: 2 });

    // 같은 격자를 clip 없이 채우면 위 줄을 거쳐 오른쪽까지 칠한다
    const free = grid(rows);
    fillApi.fill(free, { x: 0, y: 1 }, RED, { mode: 'contiguous', clip: null });
    expect(toRows(free)).toEqual(['rrrrr', 'rr#rr', 'rr#rr']);
  });

  it('clip이 있으면 clip 안만 칠하고, 시작점이 clip 밖이면 null이다(캔버스 밖으로 걸친 clip, 캔버스 밖 시작점)', () => {
    const buf = grid(['...', '...', '...']);
    const clip = { x: -2, y: -2, w: 4, h: 4 };
    expect(fillApi.fill(buf, { x: -1, y: -1 }, RED, { mode: 'contiguous', clip })).toBeNull();
    expect(fillApi.fill(buf, { x: 0, y: 0 }, RED, { mode: 'contiguous', clip })).toEqual({ x: 0, y: 0, w: 2, h: 2 });
    expect(toRows(buf)).toEqual(['rr.', 'rr.', '...']);

    const noClip = grid(['...']);
    const before = Uint8ClampedArray.from(noClip.data);
    expect(fillApi.fill(noClip, { x: 3, y: 0 }, RED, { mode: 'global', clip: null })).toBeNull();
    expect(fillApi.fill(noClip, { x: 0, y: -1 }, RED, { mode: 'contiguous', clip: null })).toBeNull();
    expect(noClip.data).toEqual(before);
  });
});

describe('fillApi.fill 큰 버퍼', () => {
  it('128×128 단색 버퍼를 연속 채우기하면 예외 없이 16384화소가 모두 바뀐다', () => {
    const buf = solid(128, 128, { r: 10, g: 20, b: 30, a: 255 });
    let dirty: Rect | null = null;
    expect(() => {
      dirty = fillApi.fill(buf, { x: 64, y: 64 }, RED, { mode: 'contiguous', clip: null });
    }).not.toThrow();
    expect(countColor(buf, RED)).toBe(16384);
    expect(dirty).toEqual({ x: 0, y: 0, w: 128, h: 128 });
  });

  it('128×128 단색 버퍼를 연속 채우기하면 예외 없이 16384화소가 모두 바뀐다(128×127 뱀 모양 통로도 끝까지 칠한다)', () => {
    // 짝수 줄은 통로, 홀수 줄은 벽이고 벽마다 한 칸 틈이 오른쪽 끝·왼쪽 끝으로 번갈아 난다.
    // 통로 64줄×128 + 틈 63칸 = 8255화소, 남는 벽 63줄×127 = 8001화소
    const rows: string[] = [];
    for (let y = 0; y < 127; y++) {
      if (y % 2 === 0) rows.push('.'.repeat(128));
      else if (y % 4 === 1) rows.push('#'.repeat(127) + '.');
      else rows.push('.' + '#'.repeat(127));
    }
    const buf = grid(rows);
    const dirty = fillApi.fill(buf, { x: 0, y: 0 }, RED, { mode: 'contiguous', clip: null });
    expect(countColor(buf, RED)).toBe(8255);
    expect(countColor(buf, LEGEND['#'])).toBe(8001);
    expect(countColor(buf, LEGEND['.'])).toBe(0);
    expect(dirty).toEqual({ x: 0, y: 0, w: 128, h: 127 });
  });
});
