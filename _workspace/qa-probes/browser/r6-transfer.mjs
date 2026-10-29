// 개정 6 검사(N9): 사람이 탭에서 그린 저장 안 한 작업이 editor_target {mode:'live', transfer:true}로 덮어써지지 않는지,
// discard: true를 주면 옮기고 탭이 저장 안 됨(dirty)으로 남는지 본다.
// MCP 세션 _workspace/qa-probes/mcp/r6-transfer.json과 함께 실행한다(순서는 _workspace/qa-probes/mcp/README.md).
export default async function (page, h) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const pxe = (fn, arg) => page.evaluate(fn, arg);
  const state = () =>
    pxe(() => {
      const s = window.__pxe.summary();
      return { name: s.name, width: s.width, dirty: s.dirty, undoDepth: s.undoDepth, colors: window.__pxe.colorCounts('all') };
    });
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById('pxe-mcp-status')?.getAttribute('data-mcp-state') === 'connected', null, { timeout: 30000 });
  await pxe(() => window.__pxe.run({ type: 'document.new', options: { width: 16, height: 16 } }));
  await pxe(() => window.__pxe.run({ type: 'document.rename', name: 'user-work' }));
  await pxe(() => window.__pxe.run({ type: 'tool.select', tool: 'pen' }));
  await pxe(() => window.__pxe.run({ type: 'color.setPrimary', color: { r: 8, g: 8, b: 8, a: 255 } }));
  // 사람의 획(실제 마우스)
  const c = (x, y) => pxe(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
  const a = await c(2, 2);
  const b = await c(9, 2);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  const before = await state();
  await pxe(() => window.__pxe.run({ type: 'notice.show', level: 'info', text: 'r6-user-drew' }));
  await page.waitForFunction(() => window.__pxe.summary().notice === 'r6-T-refused', null, { timeout: 40000 });
  const afterRefusal = await state();
  await page.waitForFunction(() => window.__pxe.summary().notice === 'r6-T-done', null, { timeout: 40000 });
  const afterTransfer = await state();
  const dialogs = await pxe(() => document.querySelectorAll('[role="dialog"]').length);
  const shot = await h.shot('r6-transfer-end');
  const checks = {
    userDrew: before.dirty === true && (before.colors['#080808'] ?? 0) >= 8,
    tabKeptAfterRefusal:
      afterRefusal.name === 'user-work' &&
      afterRefusal.dirty === true &&
      afterRefusal.undoDepth === before.undoDepth &&
      JSON.stringify(afterRefusal.colors) === JSON.stringify(before.colors),
    transferredWithDiscard: afterTransfer.name === 'claude-sprite' && afterTransfer.width === 8 && afterTransfer.colors['#08f8f8'] === 2,
    dirtyAfterTransfer: afterTransfer.dirty === true,
    noDialog: dialogs === 0,
    noPageErrors: errors.length === 0,
  };
  return { pass: Object.values(checks).every(Boolean), checks, detail: { before, afterRefusal, afterTransfer, errors }, shot };
}
