// QA 확인(app-main-mcp-bridge 1회차): 연결 표시가 상태 표시줄 줄 안 오른쪽 끝에 놓이고,
// 보일 때와 숨겼을 때 상태 표시줄·캔버스 영역 높이가 같은지 본다. 브리지(5199)가 떠 있어야 한다.
// 실행: node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/qa-amb-layout.mjs --url http://localhost:5180/ [--width 1024]
export default async function (page, h) {
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(
    () => {
      const el = document.getElementById('pxe-mcp-status');
      return el !== null && el.getAttribute('data-mcp-state') === 'connected' && el.hidden === false;
    },
    null,
    { timeout: 20000 },
  );
  const measure = () =>
    page.evaluate(() => {
      const el = document.getElementById('pxe-mcp-status');
      const bar = document.getElementById('pxe-statusbar');
      const row = bar.querySelector('.pxe-status');
      const host = document.getElementById('pxe-canvas-host') ?? document.querySelector('canvas')?.parentElement;
      const r = el.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      const notice = bar.querySelector('.pxe-status-notice').getBoundingClientRect();
      return {
        hidden: el.hidden,
        parentIsRow: el.parentElement === row,
        lastChildOfRow: row.lastElementChild === el,
        barH: b.height,
        rowH: rr.height,
        hostH: host ? host.getBoundingClientRect().height : null,
        el: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width },
        rowRight: rr.right,
        rowRightPad: parseFloat(getComputedStyle(row).paddingRight),
        sameLine: r.top >= rr.top - 0.5 && r.bottom <= rr.bottom + 0.5,
        fullyVisible: r.right <= rr.right + 0.5 && r.width > 0,
        noticeRight: notice.right,
      };
    });
  const shown = await measure();
  await page.evaluate(() => {
    document.getElementById('pxe-mcp-status').hidden = true;
  });
  await page.waitForTimeout(100);
  const hiddenM = await measure();
  await page.evaluate(() => {
    document.getElementById('pxe-mcp-status').hidden = false;
  });
  const shot = await h.shot('qa-amb-layout');
  const pass =
    shown.parentIsRow &&
    shown.sameLine &&
    shown.fullyVisible &&
    shown.barH === hiddenM.barH &&
    shown.hostH === hiddenM.hostH &&
    Math.abs(shown.el.right - (shown.rowRight - shown.rowRightPad)) <= 1;
  return { pass, shown, hidden: hiddenM, shot };
}
