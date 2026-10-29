// QA 확인(app-main-mcp-bridge 1회차): 구현 담당이 명세 밖으로 더한 'pageshow'(persisted) 재시작을 본다.
// 연결된 탭에서 다른 주소로 갔다가 뒤로 가기로 돌아오면(뒤로 가기 캐시) 다시 연결되고 표시가 하나뿐인지 본다.
// 브리지(5199)가 떠 있어야 한다.
export default async function (page, h) {
  const wsUrls = [];
  page.on('websocket', (ws) => wsUrls.push(ws.url()));
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(
    () => document.getElementById('pxe-mcp-status')?.getAttribute('data-mcp-state') === 'connected',
    null,
    { timeout: 20000 },
  );
  await page.evaluate(() => {
    window.__qaMarker = 'kept';
    window.__qaShows = [];
    window.addEventListener('pageshow', (e) => window.__qaShows.push(e.persisted));
  });
  await page.goto('http://localhost:5180/__pxe_mcp/status');
  await page.waitForTimeout(500);
  await page.goBack();
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  const restored = await page.evaluate(() => ({ marker: window.__qaMarker ?? null, shows: window.__qaShows ?? null }));
  let after = null;
  try {
    await page.waitForFunction(
      () => document.getElementById('pxe-mcp-status')?.getAttribute('data-mcp-state') === 'connected',
      null,
      { timeout: 20000 },
    );
    after = await page.evaluate(() => ({
      count: document.querySelectorAll('#pxe-mcp-status').length,
      state: document.getElementById('pxe-mcp-status').getAttribute('data-mcp-state'),
      hidden: document.getElementById('pxe-mcp-status').hidden,
    }));
  } catch (e) {
    after = { error: String(e) };
  }
  const fromCache = restored.marker === 'kept';
  const pass = after !== null && after.state === 'connected' && after.count === 1 && after.hidden === false;
  return { pass, fromCache, restored, after, wsUrls };
}
