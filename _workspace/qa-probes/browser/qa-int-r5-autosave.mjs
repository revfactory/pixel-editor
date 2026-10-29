// 통합 검증(개정 5): MCP autosave_resolve를 실시간 탭에서 부를 때(기록 없음·기록 있음) 탭에 대화상자가 남는지, 배너가 닫히는지 본다.
// MCP 세션 _workspace/qa-probes/mcp-int/calls-autosave.json과 함께 실행한다.
export default async function (page, h) {
  const notice = () => page.evaluate(() => window.__pxe.summary().notice);
  const dialogInfo = () => page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].map((d) => d.textContent.trim().slice(0, 120)));
  const connected = () => page.waitForFunction(() => document.getElementById('pxe-mcp-status')?.getAttribute('data-mcp-state') === 'connected', null, { timeout: 30000 });
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  // 이전 실행의 자동 저장 기록을 지운다
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await connected();
  // A: 기록 없음
  await page.evaluate(() => window.__pxe.run({ type: 'notice.show', level: 'info', text: 'qa-phaseA' }));
  const tA = Date.now();
  let dialogsDuringA = [];
  for (let i = 0; i < 80; i++) {
    const d = await dialogInfo();
    if (d.length > 0 && dialogsDuringA.length === 0) { dialogsDuringA = d; await h.shot('qa-int-r5-autosave-dialog'); }
    if ((await notice()) === 'qa-A-done') break;
    await page.waitForTimeout(250);
  }
  const aMs = Date.now() - tA;
  const dialogsAfterA = await dialogInfo();
  // 남은 대화상자를 닫는다(사람이 확인을 누른 것과 같다)
  if (dialogsAfterA.length > 0) await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  // B: 기록 만들기 → 새로 고침 → 배너
  await page.evaluate(() => window.__pxe.run({ type: 'document.new', options: { width: 16, height: 16 } }));
  await page.evaluate(() => window.__pxe.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 3, y: 3 }));
  await page.waitForTimeout(2500);
  const stored = await page.evaluate(() => Object.keys(localStorage));
  await page.reload();
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  const bannerBefore = await page.evaluate(() => { const b = document.getElementById('pxe-banner'); return b ? { hidden: b.hidden, text: b.textContent.trim().slice(0, 100) } : null; });
  await connected();
  await page.evaluate(() => window.__pxe.run({ type: 'notice.show', level: 'info', text: 'qa-phaseB' }));
  await page.waitForFunction(() => window.__pxe.summary().notice === 'qa-B-done', null, { timeout: 40000 });
  const bannerAfter = await page.evaluate(() => { const b = document.getElementById('pxe-banner'); return b ? { hidden: b.hidden } : null; });
  const restored = await page.evaluate(() => ({ px: window.__pxe.getPixel(3, 3), dirty: window.__pxe.summary().dirty }));
  const dialogsB = await dialogInfo();
  return { aMs, dialogsDuringA, dialogsAfterA, stored, bannerBefore, bannerAfter, restored, dialogsB };
}
