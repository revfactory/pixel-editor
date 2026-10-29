// 통합 검증(개정 5): 사람이 탭에서 그린 저장 안 한 작업이 editor_target {mode:'live', transfer:true}로 덮어써지는지 본다
export default async function (page, h) {
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById('pxe-mcp-status')?.getAttribute('data-mcp-state') === 'connected', null, { timeout: 30000 });
  await page.evaluate(() => window.__pxe.run({ type: 'document.new', options: { width: 16, height: 16 } }));
  await page.evaluate(() => window.__pxe.run({ type: 'document.rename', name: 'user-work' }));
  // 사람의 획(실제 마우스)
  const c = (x, y) => page.evaluate(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
  const a = await c(2, 2), b = await c(9, 2);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
  const before = await page.evaluate(() => { const s = window.__pxe.summary(); return { name: s.name, dirty: s.dirty, undoDepth: s.undoDepth, colors: window.__pxe.colorCounts('all') }; });
  await page.evaluate(() => window.__pxe.run({ type: 'notice.show', level: 'info', text: 'qa-user-drew' }));
  await page.waitForFunction(() => window.__pxe.summary().notice === 'qa-transfer-done', null, { timeout: 40000 });
  const after = await page.evaluate(() => { const s = window.__pxe.summary(); return { name: s.name, width: s.width, dirty: s.dirty, undoDepth: s.undoDepth, colors: window.__pxe.colorCounts('all') }; });
  const dialogs = await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length);
  return { before, after, dialogs };
}
