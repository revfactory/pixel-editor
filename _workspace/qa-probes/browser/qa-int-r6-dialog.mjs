// 통합 검증(개정 6): 사람이 '새 문서' 대화상자를 연 동안(대화상자는 브리지 대기 조건이 아니다, D60) Claude가 그린 화소가
// 사람이 대화상자를 확인할 때 저장 안 됨 확인 없이 사라지는지 본다. MCP 세션 calls-r6-dialog.json과 함께 실행한다.
export default async function (page, h) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const pxe = (fn, arg) => page.evaluate(fn, arg);
  const summary = () => pxe(() => {
    const s = window.__pxe.summary();
    return { name: s.name, width: s.width, height: s.height, dirty: s.dirty, undoDepth: s.undoDepth, revision: s.revision };
  });
  const dialogTexts = () => pxe(() => [...document.querySelectorAll('[role="dialog"]')].map((d) => d.textContent.trim().slice(0, 120)));

  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(() => window.__pxe.summary().name === 'qa6-dlg', null, { timeout: 40000 });
  await page.waitForTimeout(300);
  const before = await summary();

  // 사람: 메뉴의 '새 문서'를 누른다(저장됨 상태라 확인 없이 크기 대화상자가 열린다)
  await page.click('[data-action="file.new"]');
  await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
  const dialogsAtOpen = await dialogTexts();
  await pxe(() => window.__pxe.run({ type: 'notice.show', level: 'info', text: 'qa6-dialog-open' }));
  // Claude가 그리고 알릴 때까지 기다린다(대화상자는 열린 채)
  await page.waitForFunction(() => window.__pxe.summary().notice === 'qa6-claude-drew', null, { timeout: 20000 });
  const whileOpen = await summary();
  const claudePxWhileOpen = await pxe(() => window.__pxe.getPixel(4, 4));
  // 사람: 대화상자를 확인한다(첫 초점이 너비 입력칸이라 Enter가 확인이다)
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  const dialogsAfterEnter = await dialogTexts();
  const afterConfirm = await summary();
  const claudePxAfter = await pxe(() => window.__pxe.getPixel(4, 4));
  // 확인 창이 떴으면 기록하고 취소한다
  let cancelledConfirm = false;
  if (dialogsAfterEnter.length > 0) {
    await page.keyboard.press('Escape');
    cancelledConfirm = true;
    await page.waitForTimeout(300);
  }
  const final = await summary();
  await pxe(() => window.__pxe.run({ type: 'notice.show', level: 'info', text: 'qa6-dlg-done' }));
  await page.waitForFunction(() => window.__pxe.summary().notice === 'qa6-dlg-end', null, { timeout: 30000 });
  const shot = await h.shot('qa-int-r6-dialog');
  return {
    before,
    dialogsAtOpen,
    whileOpen,
    claudePxWhileOpen,
    dialogsAfterEnter,
    afterConfirm,
    claudePxAfter,
    cancelledConfirm,
    final,
    claudeWorkLostWithoutConfirm: whileOpen.dirty === true && claudePxWhileOpen === '#c808f8' && dialogsAfterEnter.length === 0 && claudePxAfter === '#00000000',
    errors,
    shot,
  };
}
