// 개정 5 검사(app-main-mcp-bridge): MCP 서버가 없을 때 브리지 클라이언트가 콘솔 오류 없이 기다리는지 본다.
// 실행: node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/r5-mcp-idle.mjs --url http://localhost:5180/
// 판정: result.pass가 true이고 출력의 console_errors·page_errors가 빈 배열이다.
export default async function (page, h) {
  const statusCodes = [];
  const wsUrls = [];
  page.on('response', (r) => {
    if (r.url().includes('/__pxe_mcp/status')) statusCodes.push(r.status());
  });
  page.on('websocket', (ws) => wsUrls.push(ws.url()));
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  const samples = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    samples.push(
      await page.evaluate(() => {
        const el = document.getElementById('pxe-mcp-status');
        return el === null ? { exists: false } : { exists: true, hidden: el.hidden, state: el.getAttribute('data-mcp-state') };
      }),
    );
    await page.waitForTimeout(1000);
  }
  const shot = await h.shot('r5-mcp-idle');
  const allHiddenWaiting = samples.every((s) => s.exists && s.hidden === true && s.state === 'waiting');
  // 재시도 간격 1·2·4·5·5…초라 30초 동안 상태 조회가 5번 이상 있어야 한다. 서버가 없으므로 WebSocket은 한 번도 열지 않는다
  const pass = allHiddenWaiting && statusCodes.length >= 5 && statusCodes.every((c) => c === 200) && wsUrls.length === 0;
  return { pass, allHiddenWaiting, lastSamples: samples.slice(-3), statusCount: statusCodes.length, statusCodes: [...new Set(statusCodes)], wsUrls, shot };
}
