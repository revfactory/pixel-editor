// 개정 5 검사(mcp-server, MCP 검토 L1~L5): MCP 세션과 같은 시간대에 에디터 탭을 열어 두고 0.5초마다 상태를 기록한다.
// 연 지 8초 뒤 사용자 편집을 흉내 내 (0,0)에 펜을 한 번 찍는다. 25초 뒤 탭을 닫는다(시나리오 종료).
// 실행 순서는 _workspace/qa-probes/mcp/r5-live.json 머리 설명을 따른다.
export default async function (page, h) {
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  const timeline = [];
  const t0 = Date.now();
  let userEdited = false;
  let shot = null;
  while (Date.now() - t0 < 25000) {
    if (!userEdited && Date.now() - t0 > 8000) {
      await page.evaluate(() => window.__pxe.stroke('pen', [{ x: 0, y: 0 }]));
      userEdited = true;
    }
    const row = await page.evaluate(() => {
      const el = document.getElementById('pxe-mcp-status');
      return {
        counts: window.__pxe.colorCounts('all'),
        notice: window.__pxe.summary().notice,
        indicator: el === null ? null : { state: el.getAttribute('data-mcp-state'), hidden: el.hidden, title: el.getAttribute('title') },
      };
    });
    timeline.push({ t: Date.now() - t0, ...row });
    if (shot === null && row.indicator !== null && row.indicator.state === 'connected') shot = await h.shot('r5-live-connected');
    await page.waitForTimeout(500);
  }
  const endShot = await h.shot('r5-live-end');
  // L2: MCP가 그린 3×3 테두리(#c808f8 8화소)가 탭에 보인다. L4: 연결 표시가 보이거나 연결 알림이 떴다
  const l2 = timeline.some((r) => r.counts['#c808f8'] === 8);
  const l4 = timeline.some((r) => (r.indicator !== null && r.indicator.state === 'connected' && r.indicator.hidden === false) || (typeof r.notice === 'string' && r.notice.includes('Claude Code(MCP)')));
  return { pass: l2 && l4, l2, l4, samples: timeline.length, first: timeline[0], last: timeline[timeline.length - 1], shot, endShot };
}
