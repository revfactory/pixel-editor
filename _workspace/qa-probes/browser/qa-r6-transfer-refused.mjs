// QA 확인용(fix-live-busy-transfer 1회차). r6-transfer.mjs와 같은 사람 조작을 한 뒤, 거부 확인 표시(r6-T-refused)까지만 본다.
// 원본은 그 뒤 'r6-T-done'을 기다리는데, 그 알림은 T09(editor_target discard: true)가 성공해야 탭에 온다.
// discard 매개변수는 R6-W2 fix-tools-doc이 더하므로, 거부 묶음(refused)만 R6-W1 코드로 판정하려고 여기서 끝낸다.
// 대화상자 수와 페이지 오류는 거부 직후 시점에서 센다.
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
  const dialogs = await pxe(() => document.querySelectorAll('[role="dialog"]').length);
  const shot = await h.shot('qa-r6-transfer-refused');
  const checks = {
    userDrew: before.dirty === true && (before.colors['#080808'] ?? 0) >= 8,
    tabKeptAfterRefusal:
      afterRefusal.name === 'user-work' &&
      afterRefusal.dirty === true &&
      afterRefusal.undoDepth === before.undoDepth &&
      JSON.stringify(afterRefusal.colors) === JSON.stringify(before.colors),
    noDialog: dialogs === 0,
    noPageErrors: errors.length === 0,
  };
  return { pass: Object.values(checks).every(Boolean), checks, detail: { before, afterRefusal, dialogs, errors }, shot };
}
