// 통합 검증(개정 6): r6-midstroke가 다루지 않는 쓰기 경로가 사람이 누르는 동안 기다리는지 본다.
// MCP 세션 _workspace/qa-probes/mcp-int/calls-r6-other.json과 함께 실행한다(qa-r6-pair.sh).
// 1) 펜 획 도중 draw_stroke(훅 stroke), 2) 사각형 끌기 도중 layer_edit add(run, 획을 끝내는 액션),
// 3) Space 화면 끌기 도중 project_save(saveProject), 4) 이동 도구 끌기 도중 draw_pixel_map.
export default async function (page, h) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const pxe = (fn, arg) => page.evaluate(fn, arg);
  const px = (x, y, layer) => pxe(([x, y, layer]) => window.__pxe.getPixel(x, y, layer === undefined ? undefined : { layer }), [x, y, layer]);
  const client = (x, y) => pxe(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
  const notice = (text) => pxe((t) => window.__pxe.run({ type: 'notice.show', level: 'info', text: t }), text);
  const summary = () => pxe(() => {
    const s = window.__pxe.summary();
    return { undoDepth: s.undoDepth, revision: s.revision, layers: s.layers.length, activeLayerIndex: s.activeLayerIndex, dirty: s.dirty, view: s.view };
  });
  const HUMAN = '#080808';
  const T = '#00000000';
  const allHave = async (cells, color, layer) => {
    for (const [x, y] of cells) if ((await px(x, y, layer)) !== color) return false;
    return true;
  };
  const waitFor = async (fn, arg, ms) => {
    const t0 = Date.now();
    try {
      await page.waitForFunction(fn, arg, { timeout: ms });
      return Date.now() - t0;
    } catch {
      return -1;
    }
  };

  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(() => window.__pxe.summary().name === 'qa6-other', null, { timeout: 40000 });
  await page.waitForTimeout(300);
  await pxe(() => window.__pxe.run({ type: 'tool.select', tool: 'pen' }));
  await pxe(() => window.__pxe.run({ type: 'toolOptions.set', patch: { pixelPerfect: false } }));
  await pxe(() => window.__pxe.run({ type: 'color.setPrimary', color: { r: 8, g: 8, b: 8, a: 255 } }));
  const s0 = await summary();

  // ── 1) 펜 획 도중 draw_stroke ──
  const human1 = [[1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [5, 2], [5, 3]];
  let p = await client(1, 1);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  for (let x = 2; x <= 5; x++) {
    p = await client(x, 1);
    await page.mouse.move(p.x, p.y);
  }
  await notice('qa6-hold1');
  await page.waitForTimeout(1500);
  const h1HeldMcp = (await px(12, 12)) === T;
  const h1HumanMid = await allHave(human1.slice(0, 5), HUMAN);
  for (let y = 2; y <= 3; y++) {
    p = await client(5, y);
    await page.mouse.move(p.x, p.y);
  }
  await page.mouse.up();
  const h1ApplyMs = await waitFor(() => window.__pxe.getPixel(12, 12) === '#080808' && window.__pxe.getPixel(14, 12) === '#080808', null, 3000);
  await page.waitForTimeout(200);
  const h1HumanKept = await allHave(human1, HUMAN);
  const s1 = await summary();

  // ── 2) 사각형 끌기 도중 layer_edit add ──
  await pxe(() => window.__pxe.run({ type: 'tool.select', tool: 'rect' }));
  const rectCorners = [[2, 8], [6, 8], [2, 11], [6, 11]];
  p = await client(2, 8);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  p = await client(6, 11);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await notice('qa6-hold2');
  await page.waitForTimeout(1500);
  const h2LayersDuring = (await summary()).layers;
  const h2PreviewDuring = await allHave(rectCorners, HUMAN, 0);
  await page.mouse.up();
  const h2ApplyMs = await waitFor((n) => window.__pxe.summary().layers.length === n + 1, s1.layers, 3000);
  await page.waitForTimeout(200);
  const h2RectKept = await allHave(rectCorners, HUMAN, 0);
  const s2 = await summary();

  // ── 3) Space 화면 끌기 도중 project_save ──
  const viewBefore = s2.view;
  p = await client(8, 8);
  await page.mouse.move(p.x, p.y);
  await page.keyboard.down('Space');
  await page.mouse.down();
  await page.mouse.move(p.x + 24, p.y + 16, { steps: 4 });
  await notice('qa6-hold3');
  await page.waitForTimeout(1500);
  const h3DirtyDuring = (await summary()).dirty;
  await page.mouse.up();
  await page.keyboard.up('Space');
  const h3SavedMs = await waitFor(() => window.__pxe.summary().dirty === false, null, 3000);
  const s3 = await summary();
  const h3Panned = s3.view.panX !== viewBefore.panX || s3.view.panY !== viewBefore.panY;

  // ── 4) 이동 도구 끌기 도중 draw_pixel_map ──
  // 레이어 0의 사각형 위쪽 줄을 선택해 아래로 한 칸 옮긴다(활성 레이어를 0으로)
  await pxe(() => window.__pxe.run({ type: 'layer.select', layerId: window.__pxe.summary().layers[0].id }));
  await pxe(() => window.__pxe.run({ type: 'selection.set', rect: { x: 2, y: 8, w: 5, h: 1 } }));
  await pxe(() => window.__pxe.run({ type: 'tool.select', tool: 'move' }));
  p = await client(3, 8);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  p = await client(3, 9);
  await page.mouse.move(p.x, p.y, { steps: 2 });
  p = await client(3, 10);
  await page.mouse.move(p.x, p.y, { steps: 2 });
  await notice('qa6-hold4');
  await page.waitForTimeout(1500);
  const h4HeldMcp = (await pxe(() => window.__pxe.getCompositePixel(14, 14))) === T;
  await page.mouse.up();
  const h4ApplyMs = await waitFor(() => window.__pxe.getCompositePixel(14, 14) === '#c808f8', null, 3000);
  await page.waitForTimeout(200);
  const h4MovedRow = await allHave([[2, 10], [3, 10], [4, 10], [5, 10], [6, 10]], HUMAN, 0);
  const s4 = await summary();
  const rows0 = await pxe(() => window.__pxe.readPixelMap({ x: 0, y: 0, width: 16, height: 16, layer: 0 }).rows);
  await notice('qa6-human-done');
  await page.waitForFunction(() => window.__pxe.summary().name === 'qa6-end', null, { timeout: 30000 });
  const dialogs = await pxe(() => document.querySelectorAll('[role="dialog"]').length);
  const shot = await h.shot('qa-int-r6-other');

  const checks = {
    h1HeldMcp,
    h1HumanMid,
    h1Applied: h1ApplyMs >= 0,
    h1HumanKept,
    h2LayerHeld: h2LayersDuring === s1.layers,
    h2PreviewDuring,
    h2Applied: h2ApplyMs >= 0,
    h2RectKept,
    h3DirtyDuring: h3DirtyDuring === true,
    h3Saved: h3SavedMs >= 0,
    h3Panned,
    h4HeldMcp,
    h4Applied: h4ApplyMs >= 0,
    h4MovedRow,
    noDialog: dialogs === 0,
    noPageErrors: errors.length === 0,
  };
  return {
    pass: Object.values(checks).every(Boolean),
    checks,
    detail: { s0, s1, s2, s3, s4, h1ApplyMs, h2ApplyMs, h3SavedMs, h4ApplyMs, rows0, errors },
    shot,
  };
}
