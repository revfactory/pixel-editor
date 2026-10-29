// 개정 6 검사(N7): 실시간 탭에서 사람이 실제 마우스로 펜 획을 긋는 도중 MCP가 문서를 바꾸는 요청을 보낼 때.
// MCP 세션 _workspace/qa-probes/mcp/r6-midstroke.json과 함께 실행한다(순서는 _workspace/qa-probes/mcp/README.md).
// 1단계: 획 도중 draw_pixel_map(2×2, (12,12)) → 1.5초 더 누른 채 끈 뒤 놓는다.
// 2단계: (8,8)을 10초 동안 누르고 있는 사이 draw_pixel_map((0,14))이 온다(8초 넘게 기다리면 '그리는 중' 오류여야 한다).
// 결과의 checks는 _workspace/qa-probes/mcp/r6-check.mjs가 세션 결과와 함께 판정한다.
export default async function (page, h) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const pxe = (fn, arg) => page.evaluate(fn, arg);
  const px = (x, y) => pxe(([x, y]) => window.__pxe.getPixel(x, y), [x, y]);
  const client = (x, y) => pxe(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
  const notice = (text) => pxe((t) => window.__pxe.run({ type: 'notice.show', level: 'info', text: t }), text);
  const dialogCount = () => pxe(() => document.querySelectorAll('[role="dialog"]').length);

  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(() => window.__pxe.summary().name === 'r6-mid', null, { timeout: 40000 });
  await page.waitForTimeout(300);
  // 사람 쪽 준비: 펜, 주 색 #080808(MCP가 쓰는 #c808f8과 다르다)
  await pxe(() => window.__pxe.run({ type: 'tool.select', tool: 'pen' }));
  // 픽셀 퍼펙트는 기본으로 켜져 있어 꺾인 칸 (5,1)을 지운다. 사람 획을 9화소 그대로 비교하려고 끈다.
  await pxe(() => window.__pxe.run({ type: 'toolOptions.set', patch: { pixelPerfect: false } }));
  await pxe(() => window.__pxe.run({ type: 'color.setPrimary', color: { r: 8, g: 8, b: 8, a: 255 } }));
  const HUMAN = '#080808';
  const MCP = '#c808f8';
  const humanFirst = [1, 2, 3, 4, 5].map((x) => [x, 1]);
  const humanAll = [...humanFirst, [5, 2], [5, 3], [5, 4], [5, 5]];
  const mcpCells = [[12, 12], [13, 12], [12, 13], [13, 13]];
  const allHave = async (cells, color) => {
    for (const [x, y] of cells) if ((await px(x, y)) !== color) return false;
    return true;
  };
  const undoBefore = await pxe(() => window.__pxe.summary().undoDepth);

  // ── 1단계 ──
  const p0 = await client(1, 1);
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  for (let x = 2; x <= 5; x++) {
    const p = await client(x, 1);
    await page.mouse.move(p.x, p.y);
  }
  const humanDrawnBeforeRequest = await allHave(humanFirst, HUMAN);
  await notice('r6-stroking');
  // MCP 세션이 알림을 보고 draw_pixel_map을 보낼 시간(폴링 200ms)보다 넉넉히 기다린다
  await page.waitForTimeout(1500);
  const humanStrokeKeptMid = await allHave(humanFirst, HUMAN);
  const mcpHeldDuringStroke = (await px(12, 12)) === '#00000000';
  const busyDuringStroke = await pxe(() => window.__pxe.summary().notice);
  for (let y = 2; y <= 5; y++) {
    const p = await client(5, y);
    await page.mouse.move(p.x, p.y);
  }
  await page.mouse.up();
  const tUp = Date.now();
  let mcpAppliedAfterRelease = false;
  try {
    await page.waitForFunction(() => window.__pxe.getPixel(12, 12) === '#c808f8', null, { timeout: 3000 });
    mcpAppliedAfterRelease = await allHave(mcpCells, MCP);
  } catch {
    mcpAppliedAfterRelease = false;
  }
  const applyMs = Date.now() - tUp;
  await page.waitForTimeout(200);
  const humanStrokeKeptFinal = await allHave(humanAll, HUMAN);
  const sumAfter = await pxe(() => {
    const s = window.__pxe.summary();
    return { undoDepth: s.undoDepth, revision: s.revision };
  });
  const finalRows = await pxe(() => window.__pxe.readPixelMap({ x: 0, y: 0, width: 16, height: 16 }).rows);
  const shot1 = await h.shot('r6-midstroke-after');
  await notice('r6-stroke-done');
  // MCP: 셀 읽기 → 실행 취소 한 번 → 셀 읽기 → 문서 이름 'r6-phase2'
  await page.waitForFunction(() => window.__pxe.summary().name === 'r6-phase2', null, { timeout: 30000 });
  const afterUndoHumanKept = await allHave(humanAll, HUMAN);
  const afterUndoMcpGone = (await px(12, 12)) === '#00000000' && (await px(13, 13)) === '#00000000';

  // ── 2단계: 오래 누르기 ──
  const q = await client(8, 8);
  await page.mouse.move(q.x, q.y);
  await page.mouse.down();
  await notice('r6-holding');
  const tHold = Date.now();
  await page.waitForTimeout(10000);
  const longHoldNotAppliedWhileHeld = (await px(0, 14)) === '#00000000';
  await page.mouse.up();
  const holdMs = Date.now() - tHold;
  await page.waitForTimeout(1500);
  const longHoldNotApplied = (await px(0, 14)) === '#00000000';
  const longHoldHumanKept = (await px(8, 8)) === HUMAN;
  await notice('r6-released');
  await page.waitForFunction(() => window.__pxe.summary().name === 'r6-done', null, { timeout: 30000 });
  const dialogs = await dialogCount();
  const shot2 = await h.shot('r6-midstroke-end');

  const checks = {
    humanDrawnBeforeRequest,
    humanStrokeKeptMid,
    mcpHeldDuringStroke,
    humanStrokeKeptFinal,
    mcpAppliedAfterRelease,
    undoDepthTwo: sumAfter.undoDepth - undoBefore === 2,
    afterUndoHumanKept,
    afterUndoMcpGone,
    longHoldNotAppliedWhileHeld,
    longHoldNotApplied,
    longHoldHumanKept,
    noDialog: dialogs === 0,
    noPageErrors: errors.length === 0,
  };
  return {
    pass: Object.values(checks).every(Boolean),
    checks,
    detail: { undoBefore, sumAfter, applyMs, holdMs, busyDuringStroke, finalRows, errors },
    shots: [shot1, shot2],
  };
}
