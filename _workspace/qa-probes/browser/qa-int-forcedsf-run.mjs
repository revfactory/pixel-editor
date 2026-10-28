// 통합 검증: CDP 화면 흉내(deviceScaleFactor) 대신 Chrome을 --force-device-scale-factor로 띄워 시나리오를 실행한다.
// 사용(프로젝트 루트): node _workspace/qa-probes/browser/qa-int-forcedsf-run.mjs <시나리오.mjs> <dsf> [url]
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const [scenario, dsfArg, urlArg] = process.argv.slice(2);
const dsf = Number(dsfArg ?? 1.25);
const url = urlArg ?? 'http://localhost:5181/';
const { chromium } = createRequire(path.join(root, '_workspace', 'tmp', 'e2e', 'package.json'))('playwright-core');
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: [`--force-device-scale-factor=${dsf}`, '--window-size=1280,800'],
});
const context = await browser.newContext({ viewport: null });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
let out;
try {
  await page.goto(url, { waitUntil: 'load' });
  const mod = await import(pathToFileURL(path.resolve(root, scenario)).href);
  out = { ok: true, dsf, inner: await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]), result: await mod.default(page, { shot: async () => null, save: () => null }), errors };
} catch (e) {
  out = { ok: false, error: String(e?.stack ?? e), errors };
} finally {
  await browser.close();
}
console.log(JSON.stringify(out, null, 2));
