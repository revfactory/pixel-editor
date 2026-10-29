// QA 확인용(mcp-headless 1회차): Vitest 없이 순수 Node(tsx)에서 헤드리스 대상의 18개 메서드를 모두 불러 본다.
// 실행: TSX_DISABLE_CACHE=1 node --import tsx _workspace/qa-probes/mcp-headless-node.ts
// 결과는 stderr로만 쓴다. stdout이 비어 있어야 한다.
import { headlessTargetApi } from '../../src/mcp/headless';

const t = headlessTargetApi.create();
const out: string[] = [];
const calls: [string, () => Promise<unknown>][] = [
  ['summary', () => t.summary()],
  ['drawPixelMap', () => t.drawPixelMap({ rows: ['KK', 'KK'], legend: { K: '#c808f8' }, x: 1, y: 1 })],
  ['stroke', () => t.stroke('pen', [{ x: 0, y: 0 }, { x: 6, y: 0 }])],
  ['getPixel', () => t.getPixel(1, 1)],
  ['getCompositePixel', () => t.getCompositePixel(1, 1)],
  ['celHash', () => t.celHash()],
  ['celCopy', () => t.celCopy().then((c) => `${c.width}x${c.height} len=${c.data.length}`)],
  ['alphaStats', () => t.alphaStats()],
  ['colorCounts', () => t.colorCounts()],
  ['run', () => t.run({ type: 'frame.add' })],
  ['exportPng', () => t.exportPng().then((r) => JSON.stringify(r).slice(0, 80))],
  ['exportSheet', () => t.exportSheet().then((r) => JSON.stringify(r).slice(0, 80))],
  ['savePalette', () => t.savePalette('hex')],
  ['loadPalette', () => t.loadPalette('080808\nc808f8\n', 'hex')],
  ['saveProject', () => t.saveProject().then((s) => `len=${s.length}`)],
  ['loadProject', () => t.saveProject().then((s) => t.loadProject(s))],
  ['readPixelMap', () => t.readPixelMap({ x: 0, y: 0, width: 4, height: 4 })],
  ['previewImage', () => t.previewImage({ maxSize: 64 }).then((r) => JSON.stringify(r).slice(0, 80))],
];
(async () => {
  let failed = 0;
  for (const [name, fn] of calls) {
    try {
      const r = await fn();
      out.push(`OK ${name}: ${typeof r === 'string' ? r.slice(0, 80) : JSON.stringify(r).slice(0, 120)}`);
    } catch (err) {
      failed += 1;
      out.push(`FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  try {
    await t.readPixelMap({ x: 99 });
    out.push('FAIL readPixelMap(x:99) 이행됨');
    failed += 1;
  } catch (err) {
    out.push(`OK readPixelMap(x:99) 거부: ${err instanceof Error ? err.message : String(err)}`);
  }
  out.push(`methods=${calls.length} failed=${failed}`);
  console.error(out.join('\n'));
  process.exitCode = failed === 0 ? 0 : 1;
})();
