// QA 확인용(debug-hook-mcp 1회차): src/debug/hook.ts·pixel-map.ts·preview-image.ts 사본에 변이를 넣고
// src/debug/hook-mcp.test.ts 사본(과 선택적으로 QA 확인 테스트 사본)이 잡는지 본다.
// src는 고치지 않는다. 사본은 _workspace/tmp/qa-debug-hook-mcp-mut/m<N>/에 만들고 별도 vitest 설정으로 실행한다.
// 실행: node _workspace/qa-probes/debug-hook-mcp-mut-run.mjs
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OUT = join(ROOT, '_workspace/tmp/qa-debug-hook-mcp-mut');
const SRC = (f) => readFileSync(join(ROOT, 'src/debug', f), 'utf8');
const UP = '../../../../src/';

const rewrite = (code) =>
  code
    .replaceAll("'../core/", `'${UP}core/`)
    .replaceAll("'../io/", `'${UP}io/`)
    .replaceAll("'../render/", `'${UP}render/`)
    .replaceAll("'../tools/", `'${UP}tools/`)
    .replaceAll("'../ui/", `'${UP}ui/`)
    .replaceAll("from './types'", `from '${UP}debug/types'`);

/** [이름, 파일, 찾을 문자열, 바꿀 문자열] */
const MUTATIONS = [
  ['기준(변이 없음, 놓침이어야 정상)', 'hook.ts', 'const PALETTE_FORMATS', 'const PALETTE_FORMATS'],
  ['행 길이 검사 제거', 'pixel-map.ts', 'if (rows[r].length !== w) {', 'if (false) {'],
  ['범례 값 엄격 형식 생략(#fff 허용)', 'pixel-map.ts', "typeof value === 'string' && STRICT_HEX.test(value) ? colorApi.parseHex(value) : null", "typeof value === 'string' ? colorApi.parseHex(value) : null"],
  ['범례 키 길이 검사 제거', 'pixel-map.ts', 'if (key.length !== 1) return', 'if (false) return'],
  ['범례에 없는 문자 검사 제거', 'pixel-map.ts', 'if (!colors.has(ch)) {', 'if (false) {'],
  ['오른쪽 경계 한 칸 허용', 'pixel-map.ts', 'x + w > W', 'x + w > W + 1'],
  ['숨긴 레이어 검사 제거', 'pixel-map.ts', 'if (!target.layer.visible) {', 'if (false) {'],
  ['같은 값도 changed에 셈', 'pixel-map.ts', 'if (d[p] === c.r && d[p + 1] === c.g && d[p + 2] === c.b && d[p + 3] === c.a) continue;', ''],
  ['null 범례를 투명으로 칠함', 'pixel-map.ts', 'const c = plan.colors.get(row[i]);', 'const c = plan.colors.get(row[i]) ?? { r: 0, g: 0, b: 0, a: 0 };'],
  ['팔레트 중복 색이 뒤 인덱스', 'pixel-map.ts', 'if (!paletteChars.has(key)) paletteChars.set(key, PIXEL_MAP_CHARS[i]);', 'paletteChars.set(key, PIXEL_MAP_CHARS[i]);'],
  ['팔레트 밖 색 문자를 0번부터', 'pixel-map.ts', 'let next = reserved;', 'let next = 0;'],
  ["'.' 범례 누락", 'pixel-map.ts', 'legend[PIXEL_MAP_TRANSPARENT] = TRANSPARENT_HEX;', ''],
  ['truncatedFrom 항상 null', 'pixel-map.ts', 'const truncatedFrom = inter.w > PIXEL_MAP_MAX || inter.h > PIXEL_MAP_MAX ? inter : null;', 'const truncatedFrom = null;'],
  ['64 자르기 생략', 'pixel-map.ts', 'w: Math.min(inter.w, PIXEL_MAP_MAX), h: Math.min(inter.h, PIXEL_MAP_MAX)', 'w: inter.w, h: inter.h'],
  ['composite를 셀로 읽음', 'pixel-map.ts', "if (source === 'composite') {", 'if (false) {'],
  ['알파 0 판정을 RGBA 전체 0으로', 'pixel-map.ts', '      if (d[p + 3] === 0) {\n        line +=', '      if (keyAt(d, p) === 0) {\n        line +='],
  ['문자 부족 시 Error 대신 ? 문자', 'pixel-map.ts', 'if (next >= PIXEL_MAP_CHARS.length) {', 'if (false) {'],
  ['체커 짝홀 뒤집기', 'preview-image.ts', '% 2 === 0;', '% 2 === 1;'],
  ['격자선 배율 2부터', 'preview-image.ts', 'grid && scale >= 4', 'grid && scale >= 2'],
  ['주선 간격 16', 'preview-image.ts', 'const MAJOR_EVERY = 8;', 'const MAJOR_EVERY = 16;'],
  ['가로선 주선 무시', 'preview-image.ts', 'const major = majorY || (onX && (x / scale) % MAJOR_EVERY === 0);', 'const major = onX && (x / scale) % MAJOR_EVERY === 0;'],
  ['간격 열 색 생략', 'preview-image.ts', 'setPixel(d, (y * width + x) * 4, GAP_COLOR);', ''],
  ['layer 무시하고 합성', 'preview-image.ts', 'const src = cels === null ? compositeApi.compositeFrame(state.doc, frames[k]) : cels[k];', 'const src = compositeApi.compositeFrame(state.doc, frames[k]);'],
  ['상한 검사 제거', 'preview-image.ts', 'if (width > PREVIEW_IMAGE_HARD_LIMIT || height > PREVIEW_IMAGE_HARD_LIMIT) {', 'if (false) {'],
  ['배율 식에서 간격 무시', 'preview-image.ts', 'Math.floor((maxSize - (n - 1) * gap) / (n * W))', 'Math.floor(maxSize / (n * W))'],
  ['단색 배경 무시', 'preview-image.ts', ': solidBuffer(scaled.width, scaled.height, bg.color)', ': checkerBuffer(scaled.width, scaled.height)'],
  ['maxSize 하한 1', 'preview-image.ts', 'v < PREVIEW_IMAGE_SIZE.min', 'v < 1'],
  ['프레임 영역 위치에 간격 빠짐', 'preview-image.ts', 'const left = k * (frameW + gap);', 'const left = k * frameW;'],
  ['버전 1', 'hook.ts', 'version: PXE_HOOK_VERSION,', 'version: 1,'],
  ['effects 외곽선 색 고정', 'hook.ts', 'color: colorApi.toHex(fx.outline.color)', "color: '#080808'"],
  ['effects scope 고정', 'hook.ts', 'scope: fx.scope,', "scope: 'cel',"],
  ['markSaved 무시', 'hook.ts', 'if (opts?.markSaved === true) deps.store.markSaved();', ''],
  ['항상 markSaved', 'hook.ts', 'if (opts?.markSaved === true) deps.store.markSaved();', 'deps.store.markSaved();'],
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, 'vitest.config.mjs'),
  `export default { test: { root: ${JSON.stringify(ROOT)}, environment: 'node', include: ['_workspace/tmp/qa-debug-hook-mcp-mut/**/*.test.ts'] } };\n`,
);

const FILES = ['hook.ts', 'pixel-map.ts', 'preview-image.ts'];
const results = [];
MUTATIONS.forEach(([name, file, from, to], i) => {
  const dir = join(OUT, `m${i + 1}`);
  mkdirSync(dir, { recursive: true });
  for (const f of FILES) {
    let code = rewrite(SRC(f));
    if (f === file) {
      if (!code.includes(from)) throw new Error(`변이 ${i + 1} '${name}': ${file}에 찾을 문자열이 없음`);
      code = code.replace(from, to);
    }
    writeFileSync(join(dir, f), code);
  }
  writeFileSync(join(dir, 'hook-mcp.test.ts'), rewrite(SRC('hook-mcp.test.ts')));
  let caught = false;
  let detail = '';
  try {
    execSync(`npx vitest run --config ${join(OUT, 'vitest.config.mjs')} ${join(dir, 'hook-mcp.test.ts')}`, { cwd: ROOT, stdio: 'pipe' });
  } catch (e) {
    caught = true;
    const out = String(e.stdout ?? '');
    detail = (out.match(/Tests\s+.*$/m) ?? [''])[0];
  }
  results.push({ n: i + 1, name, file, caught, detail });
  console.log(`m${i + 1}\t${caught ? '잡음' : '놓침'}\t${file}\t${name}\t${detail}`);
});
const missed = results.filter((r) => !r.caught && r.n !== 1);
console.log(`\n변이 ${results.length - 1}개 중 놓침 ${missed.length}개`);
