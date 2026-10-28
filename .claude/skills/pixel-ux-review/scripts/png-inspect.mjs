#!/usr/bin/env node
// 내보낸 PNG를 외부 패키지 없이 디코딩해 픽셀 아트 기준으로 검사한다.
// 사용법:
//   node png-inspect.mjs <파일.png> [--palette "#080808,#08f8f8"] [--palette-file x.hex]
//                        [--grid 32x32] [--sheet-json sheet.json] [--expect-size 192x32] [--json]
// 검사 항목: 크기, 반투명 화소 수, 색 수, 팔레트 밖 색, 격자 칸별 빈 칸, 시트 JSON 좌표와 크기
// 종료 코드: 0 문제 없음, 1 문제 있음, 2 읽기 실패
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const file = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && argv[i - 1] !== '--json'));
const asJson = argv.includes('--json');
if (!file) { console.error('사용법: node png-inspect.mjs <파일.png> [옵션]'); process.exit(2); }

function decodePng(buf) {
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!SIG.every((b, i) => buf[i] === b)) throw new Error('PNG 시그니처가 아니다');
  let pos = 8, ihdr = null, plte = null, trns = null;
  const idat = [];
  const chunks = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    chunks.push(type);
    if (type === 'IHDR') ihdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], colorType: data[9], interlace: data[12] };
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!ihdr) throw new Error('IHDR 청크가 없다');
  const { width, height, depth, colorType, interlace } = ihdr;
  if (interlace) throw new Error('인터레이스 PNG는 지원하지 않는다');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`알 수 없는 색 형식 ${colorType}`);
  if (colorType !== 3 && depth !== 8) throw new Error(`색 형식 ${colorType}의 비트 깊이 ${depth}는 지원하지 않는다(8비트만)`);
  const bitsPerPixel = channels * depth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (f !== 0) throw new Error(`알 수 없는 필터 ${f}`);
      cur[x] = v & 255;
    }
    prev = cur;
  }
  // RGBA로 펼친다
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colorType === 6) { rgba.set(row.subarray(x * 4, x * 4 + 4), o); }
      else if (colorType === 2) { rgba[o] = row[x * 3]; rgba[o + 1] = row[x * 3 + 1]; rgba[o + 2] = row[x * 3 + 2]; rgba[o + 3] = 255; }
      else if (colorType === 0) { rgba[o] = rgba[o + 1] = rgba[o + 2] = row[x]; rgba[o + 3] = 255; }
      else if (colorType === 4) { rgba[o] = rgba[o + 1] = rgba[o + 2] = row[x * 2]; rgba[o + 3] = row[x * 2 + 1]; }
      else {
        const bit = x * depth;
        const idx = (row[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
        rgba[o] = plte[idx * 3]; rgba[o + 1] = plte[idx * 3 + 1]; rgba[o + 2] = plte[idx * 3 + 2];
        rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }
  return { width, height, depth, colorType, chunks, rgba };
}

const hex2 = (n) => n.toString(16).padStart(2, '0');
const parseHex = (s) => {
  const h = s.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(h)) return `#${h}`;
  if (/^[0-9a-f]{8}$/.test(h)) return h.endsWith('ff') ? `#${h.slice(0, 6)}` : `#${h}`;
  return null;
};

let png;
try { png = decodePng(readFileSync(file)); } catch (e) { console.error(`읽기 실패: ${file}: ${e.message}`); process.exit(2); }
const { width, height, rgba } = png;
const problems = [];

// 알파와 색 집합
let transparent = 0, opaque = 0, partial = 0;
const colors = new Map();
for (let i = 0; i < rgba.length; i += 4) {
  const a = rgba[i + 3];
  if (a === 0) { transparent++; continue; }
  if (a === 255) opaque++; else partial++;
  const key = a === 255 ? `#${hex2(rgba[i])}${hex2(rgba[i + 1])}${hex2(rgba[i + 2])}` : `#${hex2(rgba[i])}${hex2(rgba[i + 1])}${hex2(rgba[i + 2])}${hex2(a)}`;
  colors.set(key, (colors.get(key) ?? 0) + 1);
}
if (partial > 0) problems.push(`반투명 화소 ${partial}개(알파가 0도 255도 아님). 안티앨리어싱이나 보간 확대를 의심한다`);
const colorChunks = png.chunks.filter((c) => ['gAMA', 'iCCP', 'sRGB'].includes(c));
if (colorChunks.length) problems.push(`색 보정 청크 ${colorChunks.join(', ')}가 들어 있다. 엔진에서 색이 달라질 수 있다`);

// 기대 크기
const expect = opt('--expect-size');
if (expect) {
  const [ew, eh] = expect.split('x').map(Number);
  if (ew !== width || eh !== height) problems.push(`크기 ${width}x${height}가 기대값 ${ew}x${eh}와 다르다`);
}

// 팔레트
let paletteList = null;
if (opt('--palette')) paletteList = opt('--palette').split(',');
if (opt('--palette-file')) {
  const text = readFileSync(opt('--palette-file'), 'utf8');
  paletteList = text.startsWith('GIMP Palette')
    ? text.split('\n').filter((l) => /^\s*\d+\s+\d+\s+\d+/.test(l)).map((l) => { const [r, g, b] = l.trim().split(/\s+/).map(Number); return `#${hex2(r)}${hex2(g)}${hex2(b)}`; })
    : text.split('\n').filter((l) => l.trim());
}
let outside = [];
if (paletteList) {
  const pal = new Set(paletteList.map(parseHex).filter(Boolean));
  outside = [...colors.keys()].filter((c) => !pal.has(c));
  if (outside.length) problems.push(`팔레트 밖 색 ${outside.length}개: ${outside.slice(0, 12).join(', ')}`);
}

// 격자 칸 검사
let grid = null;
if (opt('--grid')) {
  const [cw, ch] = opt('--grid').split('x').map(Number);
  if (width % cw || height % ch) problems.push(`이미지 ${width}x${height}가 칸 크기 ${cw}x${ch}로 나누어떨어지지 않는다`);
  const cols = Math.floor(width / cw), rows = Math.floor(height / ch);
  const empty = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    let any = false;
    for (let y = r * ch; y < (r + 1) * ch && !any; y++) for (let x = c * cw; x < (c + 1) * cw; x++) if (rgba[(y * width + x) * 4 + 3]) { any = true; break; }
    if (!any) empty.push(r * cols + c);
  }
  grid = { cell: `${cw}x${ch}`, cols, rows, cells: cols * rows, empty_cells: empty };
}

// 시트 JSON 대조
let sheet = null;
if (opt('--sheet-json')) {
  const j = JSON.parse(readFileSync(opt('--sheet-json'), 'utf8'));
  const frames = Array.isArray(j.frames) ? j.frames : Object.values(j.frames ?? {});
  const bad = frames.filter((f) => !f.frame || f.frame.x < 0 || f.frame.y < 0 || f.frame.x + f.frame.w > width || f.frame.y + f.frame.h > height);
  if (bad.length) problems.push(`시트 JSON 프레임 ${bad.length}개가 PNG 범위를 벗어난다`);
  if (j.meta?.size && (j.meta.size.w !== width || j.meta.size.h !== height)) problems.push(`시트 JSON meta.size ${j.meta.size.w}x${j.meta.size.h}가 PNG 크기 ${width}x${height}와 다르다`);
  const noDuration = frames.filter((f) => !Number.isInteger(f.duration)).length;
  if (noDuration) problems.push(`duration이 정수가 아닌 프레임 ${noDuration}개`);
  sheet = { frames: frames.length, durations: [...new Set(frames.map((f) => f.duration))], tags: (j.meta?.frameTags ?? []).map((t) => `${t.name}:${t.from}-${t.to}`) };
}

const report = {
  file, width, height, color_type: png.colorType, bit_depth: png.depth,
  alpha: { transparent, opaque, partial },
  color_count: colors.size,
  colors: [...colors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 32).map(([c, n]) => ({ color: c, count: n })),
  outside_palette: outside, grid, sheet, problems, ok: problems.length === 0,
};
if (asJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`${file}: ${width}x${height}, 색 형식 ${png.colorType}, ${png.depth}비트`);
  console.log(`알파: 투명 ${transparent}, 불투명 ${opaque}, 반투명 ${partial} | 색 ${colors.size}개`);
  console.log(`많이 쓴 색: ${report.colors.slice(0, 10).map((c) => `${c.color}(${c.count})`).join(' ')}`);
  if (grid) console.log(`격자 ${grid.cell}: ${grid.cols}x${grid.rows}칸, 빈 칸 ${grid.empty_cells.length ? grid.empty_cells.join(',') : '없음'}`);
  if (sheet) console.log(`시트 JSON: 프레임 ${sheet.frames}개, duration ${sheet.durations.join('/')}, 태그 ${sheet.tags.join(' ') || '없음'}`);
  for (const p of problems) console.log(`문제: ${p}`);
  console.log(report.ok ? '결과: 문제 없음' : `결과: 문제 ${problems.length}건`);
}
process.exit(report.ok ? 0 : 1);
