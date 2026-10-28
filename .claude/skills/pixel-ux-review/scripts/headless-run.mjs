#!/usr/bin/env node
// Chrome 확장 프로그램 없이 설치된 Chrome을 헤드리스로 띄워 검토 시나리오를 실행한다.
// 사용법(프로젝트 루트에서):
//   node .claude/skills/pixel-ux-review/scripts/headless-run.mjs <시나리오.mjs> [--url http://localhost:5180/]
//        [--width 1440 --height 900 --dpr 1 | --force-dsf 1.25] [--headed]
//   --dpr: 화면 흉내(CDP deviceScaleFactor). 레이아웃은 배율 1로 계산되므로 소수 CSS 크기에서 생기는 표시 결함은 재현되지 않는다.
//   --force-dsf: Chrome을 --force-device-scale-factor로 띄워 실제 고배율 화면처럼 레이아웃한다. 소수 배율 표시 검사에는 이쪽을 쓴다.
// 시나리오 파일은 `export default async function (page, h) { ... return 결과 }` 형태다.
//   page: Playwright Page. page.mouse.click(x, y), page.keyboard.press('KeyB'), page.evaluate(...) 등을 쓴다.
//   h.shot(이름): _workspace/tmp/ux/<이름>.png 로 화면을 저장하고 경로를 돌려준다.
//   h.save(이름, base64): base64를 _workspace/tmp/ux/<이름> 파일로 저장하고 경로를 돌려준다.
// 출력: { ok, url, result, console_errors, page_errors } JSON. 시나리오가 예외를 던지면 ok=false.
// 준비: npm install --prefix _workspace/tmp/e2e playwright-core (프로젝트 package.json은 건드리지 않는다)
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const scenarioPath = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && argv[i - 1] !== '--headed'));
if (!scenarioPath) { console.error('사용법: node headless-run.mjs <시나리오.mjs> [--url ...]'); process.exit(2); }

const runnerPkg = path.join(root, '_workspace', 'tmp', 'e2e', 'package.json');
if (!existsSync(runnerPkg)) {
  console.error('playwright-core가 없다. 먼저 실행하라: mkdir -p _workspace/tmp/e2e && echo \'{"private":true}\' > _workspace/tmp/e2e/package.json && npm install --prefix _workspace/tmp/e2e playwright-core');
  process.exit(2);
}
const { chromium } = createRequire(runnerPkg)('playwright-core');
const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .find((p) => existsSync(p));
if (!CHROME) { console.error('설치된 Chrome을 찾지 못했다.'); process.exit(2); }

const url = opt('--url', 'http://localhost:5180/');
const outDir = path.join(root, '_workspace', 'tmp', 'ux');
mkdirSync(outDir, { recursive: true });

const width = Number(opt('--width', 1440));
const height = Number(opt('--height', 900));
const forceDsf = opt('--force-dsf', null);
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: !argv.includes('--headed'),
  args: forceDsf === null ? [] : [`--force-device-scale-factor=${Number(forceDsf)}`, `--window-size=${width},${height}`],
});
// --force-dsf에서는 viewport를 지정하지 않아야 Chrome이 강제 배율로 레이아웃한다
const context = await browser.newContext(forceDsf === null
  ? { viewport: { width, height }, deviceScaleFactor: Number(opt('--dpr', 1)) }
  : { viewport: null });
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => pageErrors.push(String(e)));
// 브라우저 대화상자가 뜨면 자동화가 멈추지 않도록 닫고 기록한다
page.on('dialog', async (d) => { pageErrors.push(`대화상자가 떴다(${d.type()}): ${d.message()}`); await d.dismiss(); });

const h = {
  shot: async (name) => { const p = path.join(outDir, `${name}.png`); await page.screenshot({ path: p }); return path.relative(root, p); },
  save: (name, b64) => { const p = path.join(outDir, name); writeFileSync(p, Buffer.from(b64, 'base64')); return path.relative(root, p); },
};

let out;
try {
  await page.goto(url, { waitUntil: 'load' });
  const mod = await import(pathToFileURL(path.resolve(root, scenarioPath)).href);
  const result = await mod.default(page, h);
  out = { ok: true, url, device_pixel_ratio: await page.evaluate(() => devicePixelRatio), result, console_errors: consoleErrors, page_errors: pageErrors };
} catch (e) {
  out = { ok: false, url, error: String(e?.stack ?? e), console_errors: consoleErrors, page_errors: pageErrors };
} finally {
  await browser.close();
}
console.log(JSON.stringify(out, null, 2));
process.exit(out.ok ? 0 : 1);
