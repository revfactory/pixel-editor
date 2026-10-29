// 통합 검증(개정 5): 가짜 브리지(fake-bridge.mjs)에 접속한 탭이 허용 목록 밖 요청을 거부하는지 볼 때 탭을 열어 둔다
export default async function (page, h) {
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForTimeout(10000);
  return { dialogs: await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length), notice: await page.evaluate(() => window.__pxe.summary().notice) };
}
