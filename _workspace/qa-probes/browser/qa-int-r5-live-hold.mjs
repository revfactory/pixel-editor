// 통합 검증(개정 5): MCP 세션이 끝날 때까지 에디터 탭을 열어 두고 연결 표시·알림을 기록한다.
// 탭 문서 이름이 'qa-done'이 되면(세션 마지막 단계의 doc_rename) 끝난다. 최대 120초.
export default async function (page, h) {
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  const t0 = Date.now();
  const timeline = [];
  let connectedShot = null;
  let lastState = null;
  while (Date.now() - t0 < 120000) {
    const row = await page.evaluate(() => {
      const el = document.getElementById('pxe-mcp-status');
      const s = window.__pxe.summary();
      return {
        name: s.name,
        notice: s.notice,
        indicator: el === null ? null : { state: el.getAttribute('data-mcp-state'), hidden: el.hidden, text: el.textContent, title: el.getAttribute('title'), parent: el.parentElement && el.parentElement.id, last: el.parentElement && el.parentElement.lastElementChild === el },
      };
    });
    const key = JSON.stringify([row.indicator && row.indicator.state, row.indicator && row.indicator.hidden, row.notice]);
    if (key !== lastState) { timeline.push({ t: Date.now() - t0, ...row }); lastState = key; }
    if (connectedShot === null && row.indicator && row.indicator.state === 'connected') connectedShot = await h.shot('qa-int-r5-live-connected');
    if (row.name === 'qa-done') break;
    await page.waitForTimeout(250);
  }
  const final = await page.evaluate(() => ({ summary: window.__pxe.summary(), counts: window.__pxe.colorCounts('all') }));
  const endShot = await h.shot('qa-int-r5-live-end');
  return { elapsed: Date.now() - t0, timeline, final: { name: final.summary.name, width: final.summary.width, height: final.summary.height, layers: final.summary.layers, frames: final.summary.frames, undoDepth: final.summary.undoDepth, revision: final.summary.revision }, connectedShot, endShot };
}
