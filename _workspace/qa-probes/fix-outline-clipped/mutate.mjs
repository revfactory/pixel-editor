// outline.ts에 변이를 넣고 outline.test.ts가 잡아내는지 확인한다(소스는 건드리지 않고 사본으로 실행).
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
const root = '/Users/robin/Downloads/pixel-editor';
const src = readFileSync(join(root, 'src/core/outline.ts'), 'utf8');
const test = readFileSync(join(root, 'src/core/outline.test.ts'), 'utf8');
const base = join(root, '_workspace/qa-probes/fix-outline-clipped/mut');
rmSync(base, { recursive: true, force: true });

const ANCHOR = "    const countAt = (x: number, y: number): void => {\n";
const mutants = {
  'M0-원본': (s) => s,
  // 고치기 전 규칙: clip 밖 띠 위치는 세지 않는다
  'M1-옛규칙clip검사': (s) => s.replace(ANCHOR, ANCHOR + "      const c = opts.clip; if (c !== null && !(x >= c.x && x < c.x + c.w && y >= c.y && y < c.y + c.h)) return;\n"),
  // 띠 판정에 clip을 무시한 원본 알파를 쓴다(clip 밖 불투명 화소 둘레까지 센다)
  'M2-띠판정에clip무시': (s) => s.replace("        if (isSolid(x + dx, y + dy)) {\n          clipped++;", "        const nx = x + dx, ny = y + dy;\n        if (nx >= 0 && nx < w && ny >= 0 && ny < h && snapAll[ny * w + nx] === 1) {\n          clipped++;")
    .replace("  const box = new DirtyBox();\n  let painted = 0;", "  const snapAll = new Uint8Array(w * h);\n  for (let p = 0; p < w * h; p++) if (d[p * 4 + 3] > 0) snapAll[p] = 1;\n  const box = new DirtyBox();\n  let painted = 0;"),
  // clip 때문에 칠하지 않은 캔버스 안 위치도 센다
  'M3-캔버스안clip밖도셈': (s) => s.replace("  return { dirty: box.rect(), painted, clipped };\n}\n\nfunction replaceColor",
    "  if (outside && opts.clip !== null) {\n    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {\n      if (x >= region.x0 && x < region.x1 && y >= region.y0 && y < region.y1) continue;\n      if (solid[y * w + x] === 1) continue;\n      if (offsets.some(([dx, dy]) => isSolid(x + dx, y + dy))) clipped++;\n    }\n  }\n  return { dirty: box.rect(), painted, clipped };\n}\n\nfunction replaceColor"),
  // 맞닿은 화소마다 센다(중복)
  'M4-중복셈': (s) => s.replace("          clipped++;\n          return;", "          clipped++;"),
  // 띠 모서리(대각) 위치를 빼먹는다
  'M5-모서리누락': (s) => s.replace("for (let x = -1; x <= w; x++) {", "for (let x = 0; x < w; x++) {"),
};
const out = [];
for (const [name, f] of Object.entries(mutants)) {
  const m = f(src);
  if (name !== 'M0-원본' && m === src) { out.push(`${name}: 변이 적용 실패`); continue; }
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'outline.ts'), m);
  writeFileSync(join(dir, 'outline.test.ts'), test);
  writeFileSync(join(dir, 'types.ts'), readFileSync(join(root, 'src/core/types.ts'), 'utf8'));
  let res;
  try {
    const o = execSync(`npx vitest run "${join(dir, 'outline.test.ts')}" 2>&1`, { cwd: root, encoding: 'utf8' });
    res = '통과(변이를 못 잡음) ' + (o.match(/Tests\s+.*$/m)?.[0] ?? '');
  } catch (e) {
    const o = e.stdout ?? '';
    const failed = [...o.matchAll(/ FAIL .*?> (.*)$/gm)].map((x) => x[1].trim());
    res = '실패(잡음) ' + (o.match(/Tests\s+.*$/m)?.[0] ?? '') + '\n    ' + [...new Set(failed)].join('\n    ');
  }
  out.push(`${name}: ${res}`);
}
console.log(out.join('\n'));
