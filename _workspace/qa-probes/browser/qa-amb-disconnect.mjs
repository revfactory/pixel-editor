// QA 확인(app-main-mcp-bridge 1회차): 연결된 뒤 브리지 프로세스가 끝나면 표시가 숨겨지고 waiting으로 돌아가며,
// 끊김 알림이 뜨고 콘솔 오류가 없는지 본다. 이 시나리오를 띄운 뒤 몇 초 안에 브리지 프로세스를 바깥에서 끝낸다.
export default async function (page, h) {
  const wsUrls = [];
  page.on('websocket', (ws) => wsUrls.push(ws.url()));
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(
    () => document.getElementById('pxe-mcp-status')?.getAttribute('data-mcp-state') === 'connected',
    null,
    { timeout: 20000 },
  );
  const connectedAt = Date.now();
  let after = null;
  try {
    await page.waitForFunction(
      () => {
        const el = document.getElementById('pxe-mcp-status');
        return el !== null && el.getAttribute('data-mcp-state') === 'waiting' && el.hidden === true;
      },
      null,
      { timeout: 30000 },
    );
    // 다시 시도가 몇 번 지나가도록 기다린다(서버가 없으니 소켓을 다시 열지 않아야 한다)
    await page.waitForTimeout(8000);
    after = await page.evaluate(() => {
      const el = document.getElementById('pxe-mcp-status');
      return { state: el.getAttribute('data-mcp-state'), hidden: el.hidden, notice: window.__pxe.summary().notice };
    });
  } catch (e) {
    after = { error: String(e) };
  }
  const pass =
    after !== null &&
    after.state === 'waiting' &&
    after.hidden === true &&
    typeof after.notice === 'string' &&
    after.notice.includes('끊겼습니다') &&
    wsUrls.length === 1;
  return { pass, after, wsUrls, waitedMs: Date.now() - connectedAt };
}
