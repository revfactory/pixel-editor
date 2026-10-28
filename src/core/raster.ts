// 직선·사각형·타원·브러시·픽셀 퍼펙트·대칭을 다루는 순수 화소 알고리즘.
// 같은 웨이브의 buffer.ts를 쓰지 않으므로 버퍼는 (y*width+x)*4 인덱스로 직접 읽고 쓴다.
import type {
  BrushSize,
  PixelBuffer,
  PixelPerfectFilter,
  PlotOptions,
  Point,
  RGBA,
  RasterApi,
  Rect,
} from './types';

// 정수가 아닌 좌표가 들어오면 Bresenham 종료 조건(x0==x1 && y0==y1)이 영영 맞지 않아
// 무한 반복이 된다. 조용히 넘기지 않고 호출한 쪽의 결함으로 드러낸다.
function assertInt(n: number, name: string): void {
  if (!Number.isInteger(n)) throw new RangeError(`${name}는 정수여야 한다: ${n}`);
}

function assertPoint(p: Point, name: string): void {
  assertInt(p.x, `${name}.x`);
  assertInt(p.y, `${name}.y`);
}

function line(a: Point, b: Point): Point[] {
  assertPoint(a, 'a');
  assertPoint(b, 'b');
  // algorithms.md 2절 의사 코드를 그대로 옮긴다
  let x0 = a.x;
  let y0 = a.y;
  const x1 = b.x;
  const y1 = b.y;
  const dx = Math.abs(x1 - x0);
  const sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0);
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  const out: Point[] = [];
  for (;;) {
    out.push({ x: x0, y: y0 });
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x0 += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y0 += sy;
    }
  }
  return out;
}

interface Box {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function boxOf(a: Point, b: Point): Box {
  assertPoint(a, 'a');
  assertPoint(b, 'b');
  return {
    x0: Math.min(a.x, b.x),
    y0: Math.min(a.y, b.y),
    x1: Math.max(a.x, b.x),
    y1: Math.max(a.y, b.y),
  };
}

function allInBox(box: Box): Point[] {
  const out: Point[] = [];
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) out.push({ x, y });
  }
  return out;
}

function rect(a: Point, b: Point, filled: boolean): Point[] {
  const box = boxOf(a, b);
  // 너비나 높이가 1이면 테두리가 곧 상자 전체다
  if (filled || box.x1 - box.x0 < 2 || box.y1 - box.y0 < 2) return allInBox(box);
  const out: Point[] = [];
  for (let y = box.y0; y <= box.y1; y++) {
    if (y === box.y0 || y === box.y1) {
      for (let x = box.x0; x <= box.x1; x++) out.push({ x, y });
    } else {
      out.push({ x: box.x0, y });
      out.push({ x: box.x1, y });
    }
  }
  return out;
}

/**
 * 경계 상자에 맞춘 중점 타원(Zingl의 사각형 지정 Bresenham 타원).
 * 한 사분면만 계산하고 상자 중심 기준으로 네 방향에 반사한다. 반사 쌍의 좌표 합이
 * 항상 x0+x1, y0+y1이라 짝수 너비·높이에서도 좌우·상하 대칭이 정수 연산으로 보장된다.
 * 결과는 행마다 [왼쪽 끝, 오른쪽 끝] 범위로 모은다(같은 칸을 여러 번 찍어도 중복이 남지 않게).
 */
function ellipseRows(box: Box): Map<number, number[]> {
  const rows = new Map<number, number[]>();
  const put = (x: number, y: number): void => {
    const list = rows.get(y);
    if (list === undefined) rows.set(y, [x]);
    else if (!list.includes(x)) list.push(x);
  };

  let x0 = box.x0;
  let x1 = box.x1;
  const a = x1 - x0;
  const b = box.y1 - box.y0;
  let b1 = b & 1;
  // 512×512 상자에서도 오차 항은 2^53보다 훨씬 작아 정수 연산이 정확하다
  let dx = 4 * (1 - a) * b * b;
  let dy = 4 * (b1 + 1) * a * a;
  let err = dx + dy + b1 * a * a;
  let y0 = box.y0 + Math.floor((b + 1) / 2);
  let y1 = y0 - b1;
  const a8 = 8 * a * a;
  b1 = 8 * b * b;

  do {
    put(x1, y0);
    put(x0, y0);
    put(x0, y1);
    put(x1, y1);
    const e2 = 2 * err;
    if (e2 <= dy) {
      y0++;
      y1--;
      dy += a8;
      err += dy;
    }
    if (e2 >= dx || 2 * err > dy) {
      x0++;
      x1--;
      dx += b1;
      err += dx;
    }
  } while (x0 <= x1);

  // 납작한 타원은 x가 먼저 가운데에 닿아 위·아래 끝이 비므로 가운데 열로 끝을 잇는다
  while (y0 - y1 <= b) {
    put(x0 - 1, y0);
    put(x1 + 1, y0);
    y0++;
    put(x0 - 1, y1);
    put(x1 + 1, y1);
    y1--;
  }
  return rows;
}

function ellipse(a: Point, b: Point, filled: boolean): Point[] {
  const box = boxOf(a, b);
  if (box.x1 === box.x0 || box.y1 === box.y0) return allInBox(box);
  const rows = ellipseRows(box);
  const out: Point[] = [];
  for (let y = box.y0; y <= box.y1; y++) {
    const xs = rows.get(y);
    if (xs === undefined) continue;
    // 상자 밖 좌표는 쓰지 않는다. 대칭 쌍이 함께 상자 안에 있으므로 걸러도 대칭은 유지된다
    const inside = xs.filter((x) => x >= box.x0 && x <= box.x1).sort((p, q) => p - q);
    if (inside.length === 0) continue;
    if (filled) {
      const left = inside[0];
      const right = inside[inside.length - 1];
      for (let x = left; x <= right; x++) out.push({ x, y });
    } else {
      for (const x of inside) out.push({ x, y });
    }
  }
  return out;
}

function constrainSquare(a: Point, b: Point): Point {
  assertPoint(a, 'a');
  assertPoint(b, 'b');
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  // 한 축의 변화가 0이면 부호가 없으므로 양의 방향으로 둔다(그래야 정사각형이 된다)
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  return { x: a.x + sx * side, y: a.y + sy * side };
}

function stampRange(size: BrushSize): { readonly lo: number; readonly hi: number } {
  if (!Number.isInteger(size) || size < 1 || size > 4) {
    throw new RangeError(`브러시 크기는 1~4 정수여야 한다: ${size}`);
  }
  // 짝수 크기의 기준 화소가 가운데 네 칸 중 왼쪽 위가 되도록 음의 방향을 내림으로 정한다
  return { lo: -Math.floor((size - 1) / 2), hi: Math.ceil((size - 1) / 2) };
}

function stamp(p: Point, size: BrushSize): Point[] {
  assertPoint(p, 'p');
  const { lo, hi } = stampRange(size);
  const out: Point[] = [];
  for (let oy = lo; oy <= hi; oy++) {
    for (let ox = lo; ox <= hi; ox++) out.push({ x: p.x + ox, y: p.y + oy });
  }
  return out;
}

function mirror(p: Point, axis2: number): Point {
  assertPoint(p, 'p');
  assertInt(axis2, 'axis2');
  return { x: axis2 - p.x, y: p.y };
}

function samePoint(p: Point, q: Point): boolean {
  return p.x === q.x && p.y === q.y;
}

function pointKey(x: number, y: number): string {
  return `${x},${y}`;
}

function createPixelPerfect(mirrorAxis2: number | null): PixelPerfectFilter {
  if (mirrorAxis2 !== null) assertInt(mirrorAxis2, 'mirrorAxis2');
  // 획 화소 순서(연속 중복만 뺀 목록). L자 판정은 마지막 두 점으로 한다(algorithms.md 3절)
  const seq: Point[] = [];
  // 남은 점마다 seq 안 개수. 긴 획(수만 점)에서도 "남은 점에 있는가"를 목록 순회 없이 판정하려고 둔다
  const counts = new Map<string, number>();
  const inc = (q: Point): void => {
    const key = pointKey(q.x, q.y);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  const dec = (q: Point): void => {
    const key = pointKey(q.x, q.y);
    const n = (counts.get(key) ?? 0) - 1;
    if (n > 0) counts.set(key, n);
    else counts.delete(key);
  };
  const remains = (x: number, y: number): boolean => counts.has(pointKey(x, y));

  return {
    push(p: Point) {
      assertPoint(p, 'p');
      const c: Point = { x: p.x, y: p.y };
      const last = seq.length > 0 ? seq[seq.length - 1] : undefined;
      if (last !== undefined && samePoint(last, c)) return { add: null, remove: null };

      let dropped: Point | null = null;
      if (seq.length >= 2) {
        const a = seq[seq.length - 2];
        const b = seq[seq.length - 1];
        const corner =
          (a.x === b.x || a.y === b.y) &&
          (b.x === c.x || b.y === c.y) &&
          Math.abs(a.x - c.x) === 1 &&
          Math.abs(a.y - c.y) === 1;
        if (corner) {
          seq.pop();
          dec(b);
          dropped = b;
        }
      }
      seq.push(c);
      inc(c);

      // 펜은 remove를 대칭이 들어간 같은 PlotOptions로 restore하므로 b와 대칭 점이 함께 스냅샷으로 돌아간다.
      // 남은 점(c 포함)에 b나 대칭 점이 있으면 두 화소 모두 칠한 채 남아야 하므로 알리지 않는다.
      // c를 넣은 뒤 판정하는 이유: c가 b의 대칭 점일 수 있다(축 7에서 (3,1)→(3,0)→(4,0))
      let remove: Point | null = null;
      if (dropped !== null) {
        const keep =
          remains(dropped.x, dropped.y) || (mirrorAxis2 !== null && remains(mirrorAxis2 - dropped.x, dropped.y));
        if (!keep) remove = dropped;
      }
      return { add: c, remove };
    },
    points() {
      const seen = new Set<string>();
      const out: Point[] = [];
      for (const q of seq) {
        const key = pointKey(q.x, q.y);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(q);
      }
      return out;
    },
  };
}

/**
 * plot·restore가 공유하는 화소 순회. 점마다 stamp → 원래 점과 대칭 점 → clip·캔버스 검사 순서로
 * 대상 화소의 시작 인덱스를 visit에 넘기고, 넘긴 화소의 경계 사각형을 돌려준다.
 */
function forEachTarget(
  buf: PixelBuffer,
  points: readonly Point[],
  opts: PlotOptions,
  visit: (index: number) => void,
): Rect | null {
  const { lo, hi } = stampRange(opts.brushSize);
  const axis2 = opts.mirrorAxis2;
  if (axis2 !== null) assertInt(axis2, 'mirrorAxis2');
  const clip = opts.clip;
  const width = buf.width;
  const height = buf.height;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const target = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    if (clip !== null && (x < clip.x || y < clip.y || x >= clip.x + clip.w || y >= clip.y + clip.h)) return;
    visit((y * width + x) * 4);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const p of points) {
    assertPoint(p, 'point');
    for (let oy = lo; oy <= hi; oy++) {
      for (let ox = lo; ox <= hi; ox++) {
        const x = p.x + ox;
        const y = p.y + oy;
        target(x, y);
        if (axis2 !== null) target(axis2 - x, y);
      }
    }
  }
  if (minX === Infinity) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function plot(buf: PixelBuffer, points: readonly Point[], color: RGBA, opts: PlotOptions): Rect | null {
  const d = buf.data;
  // 안티앨리어싱 없이 색을 그대로 덮어쓴다. 섞지 않으므로 도구가 만드는 알파는 입력 색의 알파뿐이다
  return forEachTarget(buf, points, opts, (i) => {
    d[i] = color.r;
    d[i + 1] = color.g;
    d[i + 2] = color.b;
    d[i + 3] = color.a;
  });
}

function restore(buf: PixelBuffer, snapshot: PixelBuffer, points: readonly Point[], opts: PlotOptions): Rect | null {
  if (snapshot.width !== buf.width || snapshot.height !== buf.height) {
    throw new RangeError(
      `스냅샷 크기 ${snapshot.width}×${snapshot.height}가 버퍼 크기 ${buf.width}×${buf.height}와 다르다`,
    );
  }
  const d = buf.data;
  const s = snapshot.data;
  return forEachTarget(buf, points, opts, (i) => {
    d[i] = s[i];
    d[i + 1] = s[i + 1];
    d[i + 2] = s[i + 2];
    d[i + 3] = s[i + 3];
  });
}

export const rasterApi: RasterApi = {
  line,
  rect,
  ellipse,
  constrainSquare,
  stamp,
  mirror,
  createPixelPerfect,
  plot,
  restore,
};
