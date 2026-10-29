// QA 확인용(debug-bridge-client 1회차): 실제 앱 화면에서 mountIndicator(regions.statusbar)로 붙인 연결 표시가
// connected일 때 상태 표시줄 줄 안 오른쪽 끝에 놓이는지, 표시줄 높이·캔버스 영역 높이를 바꾸는지 잰다.
// app-main-mcp-bridge 항목 명세가 host로 regions.statusbar(#pxe-statusbar)를 넘기므로 같은 요소를 쓴다.
// 실행: node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/debug-bridge-client-indicator.mjs --url http://localhost:5187/
export default async function (page, h) {
  await page.waitForSelector('#pxe-statusbar .pxe-status');
  return await page.evaluate(async () => {
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, height: r.height, width: r.width };
    };
    const bar = document.getElementById('pxe-statusbar');
    const panel = bar.querySelector('.pxe-status');
    const canvasHost = document.getElementById('pxe-canvas-host') ?? document.querySelector('main');
    const before = { bar: rect(bar), panel: rect(panel), canvas: rect(canvasHost), barDisplay: getComputedStyle(bar).display };
    const mod = await import('/src/debug/bridge-client.ts');
    const update = mod.bridgeClientApi.mountIndicator(bar);
    const el = document.getElementById('pxe-mcp-status');
    const idle = { hidden: el.hidden, display: getComputedStyle(el).display, state: el.getAttribute('data-mcp-state'), bar: rect(bar) };
    update({ state: 'connected', port: 5199, lastLabel: 'draw_pixel_map', connectedAt: new Date().toISOString() });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const after = {
      bar: rect(bar),
      panel: rect(panel),
      canvas: rect(canvasHost),
      el: rect(el),
      elDisplay: getComputedStyle(el).display,
      elMarginLeft: getComputedStyle(el).marginLeft,
      parentIsBar: el.parentElement === bar,
      text: el.textContent,
      title: el.title,
      color: getComputedStyle(el).color,
    };
    update({ state: 'waiting', port: 5199, lastLabel: 'draw_pixel_map', connectedAt: null });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const waiting = { hidden: el.hidden, display: getComputedStyle(el).display, bar: rect(bar) };
    return {
      before,
      idle,
      after,
      waiting,
      sameLineAsPanel: after.el.top >= after.panel.top - 0.5 && after.el.bottom <= after.panel.bottom + 0.5,
      barGrewBy: after.bar.height - before.bar.height,
      canvasShrankBy: before.canvas.height - after.canvas.height,
      atRightEnd: Math.abs(after.el.right - after.bar.right) < 16,
    };
  });
}
