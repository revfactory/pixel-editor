// 외곽선과 색 교체. algorithms.md 8·9절.
// 같은 웨이브의 buffer.ts를 쓰지 않고 (y*width+x)*4 인덱스로 버퍼를 직접 읽고 쓴다.
import type { OutlineApi, OutlineOptions, OutlineResult, PixelBuffer, RGBA, Rect, ReplaceResult } from './types';

/** 판정·변경을 허용하는 범위. x1, y1은 끝을 포함하지 않는다 */
interface Region {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

type Offset = readonly [number, number];

const N4: readonly Offset[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const N8: readonly Offset[] = [...N4, [1, 1], [1, -1], [-1, 1], [-1, -1]];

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

/** 바뀐 화소의 경계 상자를 모은다 */
class DirtyBox {
  private minX = Infinity;
  private minY = Infinity;
  private maxX = -Infinity;
  private maxY = -Infinity;

  add(x: number, y: number): void {
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;
  }

  rect(): Rect | null {
    if (this.minX > this.maxX) return null;
    return { x: this.minX, y: this.minY, w: this.maxX - this.minX + 1, h: this.maxY - this.minY + 1 };
  }
}

/** 화소 i(바이트 위치)를 color로 바꾼다. 이미 같은 색이면 false */
function writeIfDifferent(d: Uint8ClampedArray, i: number, color: RGBA): boolean {
  if (d[i] === color.r && d[i + 1] === color.g && d[i + 2] === color.b && d[i + 3] === color.a) return false;
  d[i] = color.r;
  d[i + 1] = color.g;
  d[i + 2] = color.b;
  d[i + 3] = color.a;
  return true;
}

function outline(buf: PixelBuffer, opts: OutlineOptions): OutlineResult {
  const w = buf.width;
  const h = buf.height;
  const d = buf.data;
  const region = regionOf(buf, opts.clip);
  // clip이 캔버스와 겹치지 않으면 불투명 화소가 하나도 없는 것과 같다
  if (region === null) return { dirty: null, painted: 0, clipped: 0 };

  // 스냅샷: 호출 시점의 불투명 여부(알파 > 0)를 따로 떠 둔다.
  // 칠하면서 판정하면 방금 칠한 외곽선을 다시 실루엣으로 보고 두께가 늘어난다.
  // clip 밖은 투명으로 본다(0으로 남겨 둔다).
  const solid = new Uint8Array(w * h);
  for (let y = region.y0; y < region.y1; y++) {
    for (let x = region.x0; x < region.x1; x++) {
      const p = y * w + x;
      if (d[p * 4 + 3] > 0) solid[p] = 1;
    }
  }
  // 캔버스 밖은 투명이다(안쪽 외곽선이 가장자리 화소를 테두리로 보는 이유)
  const isSolid = (x: number, y: number): boolean => x >= 0 && x < w && y >= 0 && y < h && solid[y * w + x] === 1;
  const offsets = opts.neighbors === 8 ? N8 : N4;
  const outside = opts.placement === 'outside';

  const box = new DirtyBox();
  let painted = 0;
  for (let y = region.y0; y < region.y1; y++) {
    for (let x = region.x0; x < region.x1; x++) {
      const self = solid[y * w + x] === 1;
      // 바깥쪽은 투명 화소만, 안쪽은 불투명 화소만 후보다
      if (self === outside) continue;
      let hit = false;
      for (const [dx, dy] of offsets) {
        // 바깥쪽: 불투명 이웃이 있으면, 안쪽: 투명 이웃이 있으면
        if (isSolid(x + dx, y + dy) === outside) {
          hit = true;
          break;
        }
      }
      if (!hit) continue;
      if (writeIfDifferent(d, (y * w + x) * 4, opts.color)) {
        painted++;
        box.add(x, y);
      }
    }
  }

  // 바깥쪽 외곽선이 캔버스 밖으로 나가야 하는 위치 수. 캔버스를 한 칸 둘러싼 띠만 이웃을 가질 수 있다.
  // 띠의 각 위치를 한 번씩만 보므로 중복이 없다.
  // 띠 위치에는 clip 검사를 하지 않는다. 선택 영역은 문서 안으로 잘리므로 띠는 늘 clip 밖이라, 검사하면
  // 선택 영역(전체 선택 포함)이 있을 때 잘림 수가 늘 0이 된다. solid가 clip 밖 화소를 이미 투명으로 두므로
  // clip 안 불투명 화소의 이웃만 세어지고, clip 때문에 칠하지 않은 캔버스 안 위치는 띠가 아니라 세어지지 않는다
  let clipped = 0;
  if (outside) {
    const countAt = (x: number, y: number): void => {
      for (const [dx, dy] of offsets) {
        if (isSolid(x + dx, y + dy)) {
          clipped++;
          return;
        }
      }
    };
    for (let x = -1; x <= w; x++) {
      countAt(x, -1);
      countAt(x, h);
    }
    for (let y = 0; y < h; y++) {
      countAt(-1, y);
      countAt(w, y);
    }
  }

  if (outside && opts.clip !== null) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (x >= region.x0 && x < region.x1 && y >= region.y0 && y < region.y1) continue;
      if (solid[y * w + x] === 1) continue;
      if (offsets.some(([dx, dy]) => isSolid(x + dx, y + dy))) clipped++;
    }
  }
  return { dirty: box.rect(), painted, clipped };
}

function replaceColor(buf: PixelBuffer, from: RGBA, to: RGBA, clip: Rect | null): ReplaceResult {
  const region = regionOf(buf, clip);
  if (region === null) return { dirty: null, count: 0 };
  // from과 to가 같으면 바뀌는 화소가 없다
  if (from.r === to.r && from.g === to.g && from.b === to.b && from.a === to.a) return { dirty: null, count: 0 };

  const w = buf.width;
  const d = buf.data;
  const box = new DirtyBox();
  let count = 0;
  for (let y: number = region.y0; y < region.y1; y++) {
    for (let x: number = region.x0; x < region.x1; x++) {
      const i = (y * w + x) * 4;
      // 허용 오차 0: 비슷한 그림자 색까지 바뀌면 팔레트 구분이 무너진다
      if (d[i] !== from.r || d[i + 1] !== from.g || d[i + 2] !== from.b || d[i + 3] !== from.a) continue;
      d[i] = to.r;
      d[i + 1] = to.g;
      d[i + 2] = to.b;
      d[i + 3] = to.a;
      count++;
      box.add(x, y);
    }
  }
  return { dirty: box.rect(), count };
}

export const outlineApi: OutlineApi = { outline, replaceColor };
