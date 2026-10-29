// 개정 5 검사(app-main-mcp-bridge): 127.0.0.1:5199에 브리지 서버가 떠 있으면 탭이 스스로 연결하고 연결 표시·알림을 보이는지 본다.
// 실행(프로젝트 루트):
//   TSX_DISABLE_CACHE=1 node --import tsx -e "import('./src/mcp/bridge-server.ts').then(m => m.bridgeServerApi.start({ port: 5199 })).then(s => console.error('listening', s.listening()))" &
//   node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/r5-mcp-connect.mjs --url http://localhost:5180/
//   kill %1
// 판정: result.pass가 true이고 console_errors·page_errors가 빈 배열이다.
export default async function (page, h) {
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  let connected = null;
  try {
    await page.waitForFunction(
      () => {
        const el = document.getElementById('pxe-mcp-status');
        return el !== null && el.getAttribute('data-mcp-state') === 'connected' && el.hidden === false;
      },
      null,
      { timeout: 20000 },
    );
    connected = await page.evaluate(() => {
      const el = document.getElementById('pxe-mcp-status');
      const r = el.getBoundingClientRect();
      const bar = document.getElementById('pxe-statusbar');
      return {
        text: el.textContent,
        title: el.getAttribute('title'),
        insideStatusbar: bar !== null && bar.contains(el),
        visibleBox: r.width > 0 && r.height > 0,
        notice: window.__pxe.summary().notice,
      };
    });
  } catch (e) {
    connected = { error: String(e) };
  }
  const shot = await h.shot('r5-mcp-connect');
  const pass =
    connected !== null &&
    connected.text === 'Claude 연결됨' &&
    typeof connected.title === 'string' &&
    connected.title.includes('127.0.0.1:5199') &&
    connected.insideStatusbar === true &&
    connected.visibleBox === true &&
    typeof connected.notice === 'string' &&
    connected.notice.includes('Claude Code(MCP)');
  return { pass, connected, shot };
}
