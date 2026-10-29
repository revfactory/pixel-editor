// 통합 검증(개정 6): 이전 minor N3 재확인. 효과 패널 select를 마우스로 바꾼 뒤 단축키 E(KeyE)가 지우개를 고르는지 본다.
export default async function (page) {
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.evaluate(() => window.__pxe.run({ type: 'tool.select', tool: 'pen' }));
  const sel = 'select[name="outline-neighbors"]';
  await page.click(sel);
  await page.keyboard.press('Escape');
  await page.selectOption(sel, { index: 1 });
  const focusTag = await page.evaluate(() => document.activeElement?.tagName ?? null);
  await page.keyboard.press('KeyE');
  await page.waitForTimeout(100);
  const toolAfterE = await page.evaluate(() => window.__pxe.summary().tool);
  return { focusTag, toolAfterE, n3Reproduced: toolAfterE !== 'eraser' };
}
