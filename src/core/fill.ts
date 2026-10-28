// 채우기(연속·전역). algorithms.md 5절.
// 같은 웨이브의 buffer.ts를 쓰지 않고 (y*width+x)*4 인덱스로 버퍼를 직접 읽고 쓴다.
import type { FillApi, FillOptions, PixelBuffer, Point, RGBA, Rect } from './types';

/** 판정·칠하기를 허용하는 범위. x1, y1은 끝을 포함하지 않는다 */
interface Region {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** 캔버스와 clip이 겹치는 범위. 겹치지 않으면 null */
function regionOf(buf: PixelBuffer, clip: Rect | null): Region | null {
  let x0 = 0;
  let y0 = 0;
  let x1 = buf.width;
  let y1 = buf.height;
  if (clip !== null) {
    x0 = Math.max(x0, clip.x);
    y0 = Math.max(y0, clip.y);
    x1 = Math.min(x1, clip.x + clip.w);
    y1 = Math.min(y1, clip.y + clip.h);
  }
  if (x0 >= x1 || y0 >= y1) return null;
  return { x0, y0, x1, y1 };
}

function fill(buf: PixelBuffer, start: Point, color: RGBA, opts: FillOptions): Rect | null {
  const region = regionOf(buf, opts.clip);
  if (region === null) return null;
  const sx = start.x;
  const sy = start.y;
  if (!Number.isInteger(sx) || !Number.isInteger(sy)) return null;
  if (sx < region.x0 || sx >= region.x1 || sy < region.y0 || sy >= region.y1) return null;

  const d = buf.data;
  const w = buf.width;
  const si = (sy * w + sx) * 4;
  const tr = d[si];
  const tg = d[si + 1];
  const tb = d[si + 2];
  const ta = d[si + 3];
  // 같은 색이면 바꿀 것이 없다. 이 검사가 있어야 아래 루프에서 칠한 화소가 다시 대상이 되지 않는다
  if (tr === color.r && tg === color.g && tb === color.b && ta === color.a) return null;

  // 허용 오차 0: RGBA 네 값이 모두 같아야 대상이다
  const isTarget = (x: number, y: number): boolean => {
    const i = (y * w + x) * 4;
    return d[i] === tr && d[i + 1] === tg && d[i + 2] === tb && d[i + 3] === ta;
  };
  const paint = (x: number, y: number): void => {
    const i = (y * w + x) * 4;
    d[i] = color.r;
    d[i + 1] = color.g;
    d[i + 2] = color.b;
    d[i + 3] = color.a;
  };

  let minX = sx;
  let maxX = sx;
  let minY = sy;
  let maxY = sy;

  if (opts.mode === 'global') {
    for (let y = region.y0; y < region.y1; y++) {
      for (let x = region.x0; x < region.x1; x++) {
        if (!isTarget(x, y)) continue;
        paint(x, y);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  } else {
    // 스캔라인 + 명시적 스택. 재귀는 64×64 이상에서 호출 스택이 넘칠 수 있다
    const stack: number[] = [sx, sy];
    while (stack.length > 0) {
      const y = stack.pop() ?? 0;
      const x = stack.pop() ?? 0;
      if (!isTarget(x, y)) continue;
      let xl = x;
      while (xl - 1 >= region.x0 && isTarget(xl - 1, y)) xl--;
      let xr = x;
      while (xr + 1 < region.x1 && isTarget(xr + 1, y)) xr++;
      for (let px = xl; px <= xr; px++) paint(px, y);
      if (xl < minX) minX = xl;
      if (xr > maxX) maxX = xr;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      // 위아래 줄은 xl..xr 범위만 본다. 한 칸 넓혀 보면 대각선으로 번진다(4방향 연결)
      for (const ny of [y - 1, y + 1]) {
        if (ny < region.y0 || ny >= region.y1) continue;
        let inSpan = false;
        for (let nx = xl; nx <= xr; nx++) {
          if (isTarget(nx, ny)) {
            if (!inSpan) {
              stack.push(nx, ny);
              inSpan = true;
            }
          } else {
            inSpan = false;
          }
        }
      }
    }
  }

  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

export const fillApi: FillApi = { fill };
