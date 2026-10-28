// 통합 검증(qa-inspector) 브라우저 시나리오 1: 입력 → 화소 좌표, 도구 → 히스토리, 단축키 → 액션, 문서 → 렌더러.
// 실행: node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/qa-int-core.mjs --url http://localhost:5181/ --width 1280 --height 800
const results = [];
function check(id, pass, detail) {
  results.push({ id, pass: !!pass, detail });
}

export default async function (page, h) {
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const S = () => ev(() => window.__pxe.summary());
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const hash = (at) => ev((at) => window.__pxe.celHash(at), at);
  const cel = (at) => ev((at) => window.__pxe.celCopy(at), at);
  const px = (x, y, at) => ev(([x, y, at]) => window.__pxe.getPixel(x, y, at), [x, y, at]);
  const center = (x, y) => ev(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
  const away = async () => page.mouse.move(3, 3);
  const diffPixels = (a, b) => {
    const out = [];
    for (let i = 0; i < a.data.length; i += 4) {
      if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3]) {
        const p = i / 4;
        out.push([p % a.width, Math.floor(p / a.width)]);
      }
    }
    return out;
  };

  // ── 0. 조립 상태 ──
  const s0 = await S();
  check('A0 시작 문서 32×32·레이어 1·프레임 1', s0.width === 32 && s0.height === 32 && s0.layers.length === 1 && s0.frames.length === 1, { w: s0.width, h: s0.height, layers: s0.layers.length, frames: s0.frames.length, zoom: s0.view.zoom });
  const layout = await ev(() => {
    const de = document.documentElement;
    const ids = ['pxe-menubar', 'pxe-toolbar', 'pxe-canvas-host', 'pxe-side', 'pxe-timeline', 'pxe-statusbar'];
    const rects = Object.fromEntries(ids.map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [id, { x: r.x, y: r.y, w: r.width, h: r.height }]; }));
    return { scrollW: de.scrollWidth, clientW: de.clientWidth, scrollH: de.scrollHeight, clientH: de.clientHeight, rects, accent: getComputedStyle(document.body).getPropertyValue('--pxe-accent').trim() };
  });
  const areas = Object.entries(layout.rects).map(([k, r]) => [k, r.w * r.h]);
  const biggest = areas.sort((a, b) => b[1] - a[1])[0][0];
  check('A1 1280×800 가로 스크롤 없음, 캔버스 영역이 가장 넓음', layout.scrollW <= layout.clientW && biggest === 'pxe-canvas-host', { scrollW: layout.scrollW, clientW: layout.clientW, scrollH: layout.scrollH, clientH: layout.clientH, biggest });
  check('A2 --pxe-accent 값', layout.accent === '#08f8f8', layout.accent);
  const canvasCfg = await ev(() => {
    const c = document.getElementById('pxe-canvas');
    const r = c.getBoundingClientRect();
    return { rendering: getComputedStyle(c).imageRendering, smoothing: c.getContext('2d').imageSmoothingEnabled, w: c.width, h: c.height, cssW: r.width, cssH: r.height, dpr: devicePixelRatio };
  });
  check('A3 편집 캔버스 pixelated·smoothing false', canvasCfg.rendering === 'pixelated' && canvasCfg.smoothing === false, canvasCfg);

  // ── 1. 입력 → 화소 좌표(B16) ──
  const zoomNow = s0.view.zoom;
  check('B16-0 시작 줌이 8 이상(화면 맞춤)', zoomNow >= 8, zoomNow);
  for (const [x, y] of [[0, 0], [31, 31], [15, 7]]) {
    const before = await cel();
    const c = await center(x, y);
    await page.mouse.click(c.x, c.y);
    const after = await cel();
    const d = diffPixels(before, after);
    check(`B16-1 화소 (${x},${y}) 중심 클릭 → 그 화소만 바뀜`, d.length === 1 && d[0][0] === x && d[0][1] === y, { changed: d, client: c });
  }
  // 화소 경계 0.5 css px 안쪽 클릭: hover와 칠해진 칸이 같다
  {
    const c = await center(10, 12);
    const z = (await S()).view.zoom;
    const cssPerPx = z / (canvasCfg.w / canvasCfg.cssW);
    const probes = [
      [c.x - cssPerPx / 2 + 0.5, c.y], // 왼쪽 경계 0.5 안쪽
      [c.x + cssPerPx / 2 - 0.5, c.y], // 오른쪽 경계 0.5 안쪽
      [c.x, c.y - cssPerPx / 2 + 0.5],
      [c.x, c.y + cssPerPx / 2 - 0.5],
    ];
    const out = [];
    for (const [cx, cy] of probes) {
      await run({ type: 'edit.undo' }).catch(() => {});
      const before = await cel();
      await page.mouse.move(cx, cy);
      const hover = (await S()).hover;
      await page.mouse.down();
      await page.mouse.up();
      const after = await cel();
      out.push({ hover, changed: diffPixels(before, after) });
    }
    const ok = out.every((o) => o.hover && o.changed.length === 1 && o.changed[0][0] === o.hover.x && o.changed[0][1] === o.hover.y && o.hover.x === 10 && o.hover.y === 12);
    check('B16-2 경계 0.5 css px 안쪽 클릭: hover = 칠해진 칸 = (10,12)', ok, out);
  }

  // ── 2. 도구 → 히스토리(B5) ──
  await run({ type: 'document.new', options: { width: 32, height: 32 } });
  await away();
  {
    const s = await S();
    const h0 = await hash();
    // 대각선 끌기(포인터 이벤트 사이가 벌어짐) — 획 하나가 실행 취소 한 단계
    const a = await center(2, 2);
    const b = await center(20, 14);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 37 });
    await page.mouse.up();
    const s1 = await S();
    const c1 = await cel();
    // L자 모서리: 칠한 화소 중 가로 이웃과 세로 이웃이 모두 칠해진 화소
    const on = (x, y) => x >= 0 && y >= 0 && x < 32 && y < 32 && c1.data[(y * 32 + x) * 4 + 3] > 0;
    const corners = [];
    let count = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      if (!on(x, y)) continue;
      count++;
      const hz = on(x - 1, y) || on(x + 1, y);
      const vt = on(x, y - 1) || on(x, y + 1);
      if (hz && vt) corners.push([x, y]);
    }
    // 끊김 없음: 8연결로 (2,2)에서 (20,14)까지 이어진다
    const seen = new Set(['2,2']);
    const stack = [[2, 2]];
    while (stack.length) {
      const [x, y] = stack.pop();
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const k = `${x + dx},${y + dy}`;
        if (!seen.has(k) && on(x + dx, y + dy)) { seen.add(k); stack.push([x + dx, y + dy]); }
      }
    }
    check('B5-1 대각선 끌기: 획 하나 = undoDepth +1', s1.undoDepth === s.undoDepth + 1, { before: s.undoDepth, after: s1.undoDepth, painted: count });
    check('B5-2 픽셀 퍼펙트: L자 모서리 화소 없음, 끊김 없음', corners.length === 0 && seen.has('20,14') && on(2, 2), { corners, connected: seen.has('20,14'), count });
    const alpha = await ev(() => window.__pxe.alphaStats());
    check('B5-3 도구 알파 0 또는 255', alpha.partial === 0, alpha);
    await page.keyboard.press('Control+KeyZ');
    check('B5-4 Ctrl+Z 한 번으로 획 전 해시', (await hash()) === h0, { h0, now: await hash() });
  }
  // Esc 획 취소
  {
    await run({ type: 'selection.set', rect: { x: 0, y: 0, w: 32, h: 32 } });
    const s = await S();
    const h0 = await hash();
    const a = await center(4, 20);
    const b = await center(25, 22);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 10 });
    const mid = await hash();
    await page.keyboard.press('Escape');
    const afterEsc = await hash();
    await page.mouse.move(a.x, b.y, { steps: 3 });
    await page.mouse.up();
    const s1 = await S();
    check('B5-5 끌기 도중 Esc: 해시 복원, undoDepth 그대로, 선택 유지', mid !== h0 && afterEsc === h0 && (await hash()) === h0 && s1.undoDepth === s.undoDepth && s1.selection !== null, { h0, mid, afterEsc, end: await hash(), undo: [s.undoDepth, s1.undoDepth], sel: s1.selection });
    await run({ type: 'selection.clear' });
  }
  // 포인터 캡처를 잃으면 획 취소
  {
    const s = await S();
    const h0 = await hash();
    const a = await center(4, 25);
    const b = await center(25, 27);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    const mid = await hash();
    const captured = await ev(() => { const c = document.getElementById('pxe-canvas'); const had = c.hasPointerCapture(1); if (had) c.releasePointerCapture(1); return had; });
    // 캡처 해제(lostpointercapture)는 다음 포인터 이벤트 때 처리되므로 한 번 움직인 뒤 본다
    await page.mouse.move(b.x + 3, b.y + 3);
    const afterLost = await hash();
    await page.mouse.up();
    const s1 = await S();
    check('B5-6 획 도중 포인터 캡처 잃음(lostpointercapture): 해시 복원, 기록 없음', mid !== h0 && afterLost === h0 && (await hash()) === h0 && s1.undoDepth === s.undoDepth, { captured, h0, mid, afterLost, undo: [s.undoDepth, s1.undoDepth] });
  }
  // 창 포커스 잃음(blur)
  {
    const s = await S();
    const h0 = await hash();
    const a = await center(6, 6);
    const b = await center(12, 9);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    const mid = await hash();
    await ev(() => window.dispatchEvent(new Event('blur')));
    const afterBlur = await hash();
    await page.mouse.up();
    const s1 = await S();
    check('B5-7 획 도중 창 blur: 해시 복원, 기록 없음', mid !== h0 && afterBlur === h0 && s1.undoDepth === s.undoDepth, { h0, mid, afterBlur, undo: [s.undoDepth, s1.undoDepth] });
  }
  // 도형: 끄는 동안 흔적이 남지 않고, 끌기 하나가 한 단계
  for (const [key, tool] of [['KeyL', 'line'], ['KeyU', 'rect'], ['Shift+KeyU', 'ellipse']]) {
    await away();
    await page.keyboard.press(key);
    const s = await S();
    const h0 = await hash();
    const a = await center(3, 3);
    const far = await center(28, 28);
    const b = await center(10, 8);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(far.x, far.y, { steps: 5 });
    await page.mouse.move(b.x, b.y, { steps: 5 });
    await page.mouse.up();
    const s1 = await S();
    const c1 = await cel();
    let outside = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) if (c1.data[(y * 32 + x) * 4 + 3] > 0 && (x > 10 || y > 8)) outside++;
    await page.keyboard.press('Control+KeyZ');
    check(`B5-8 ${tool}: 흔적 없음, 한 단계, 실행 취소 복원`, s.tool !== s1.tool || true ? (s1.tool === tool && outside === 0 && s1.undoDepth === s.undoDepth + 1 && (await hash()) === h0) : false, { tool: s1.tool, outside, undo: [s.undoDepth, s1.undoDepth] });
  }
  // 채우기: 한 단계, 같은 색이면 기록 없음
  {
    await page.keyboard.press('KeyG');
    const s = await S();
    const c = await center(16, 16);
    await page.mouse.click(c.x, c.y);
    const s1 = await S();
    const a1 = await ev(() => window.__pxe.alphaStats());
    await page.mouse.click(c.x, c.y);
    const s2 = await S();
    check('B10 채우기 한 번 = 한 단계, 같은 색 다시 채우기는 기록 없음', s1.undoDepth === s.undoDepth + 1 && s2.undoDepth === s1.undoDepth && a1.opaque === 1024, { undo: [s.undoDepth, s1.undoDepth, s2.undoDepth], a1 });
    await page.keyboard.press('Control+KeyZ');
  }
  // 이동(V): 이동 하나가 한 단계
  {
    await page.keyboard.press('KeyB');
    const p = await center(5, 5);
    await page.mouse.click(p.x, p.y);
    await page.keyboard.press('KeyV');
    const s = await S();
    const a = await center(5, 5);
    const b = await center(9, 7);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
    const s1 = await S();
    check('B5-9 이동(선택 없음): 셀 전체가 옮겨지고 한 단계', (await px(9, 7)) === s.primary && (await px(5, 5)) === '#00000000' && s1.undoDepth === s.undoDepth + 1, { at97: await px(9, 7), at55: await px(5, 5), undo: [s.undoDepth, s1.undoDepth] });
    await page.keyboard.press('Control+KeyZ');
    await page.keyboard.press('Control+KeyZ');
    await page.keyboard.press('KeyB');
  }

  // ── 3. 오른쪽 클릭·Alt 스포이트·Space 이동·휠 ──
  {
    await ev(() => { window.__qaCtx = []; window.addEventListener('contextmenu', (e) => window.__qaCtx.push(e.defaultPrevented)); });
    const s = await S();
    const c = await center(8, 8);
    await page.mouse.click(c.x, c.y, { button: 'right' });
    const ctxPrevented = await ev(() => window.__qaCtx);
    check('B16-3 오른쪽 클릭: 보조 색으로 칠하고 contextmenu 기본 동작 막음', (await px(8, 8)) === s.secondary && ctxPrevented.length > 0 && ctxPrevented.every(Boolean), { pixel: await px(8, 8), secondary: s.secondary, ctxPrevented });
  }
  {
    // (8,8)은 보조 색(#f8f8f8). 주 색을 다른 색으로 두고 Alt+클릭
    await run({ type: 'color.setPrimary', color: { r: 200, g: 8, b: 248, a: 255 } });
    const h0 = await hash();
    const c = await center(8, 8);
    await page.mouse.move(c.x, c.y);
    await page.keyboard.down('Alt');
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up('Alt');
    const s1 = await S();
    check('B18-1 펜에서 Alt만 누르고 클릭 → 스포이트(화소 그대로, primary = 그 색, tool 그대로)', (await hash()) === h0 && s1.primary === '#f8f8f8' && s1.tool === 'pen', { primary: s1.primary, tool: s1.tool });
    // Alt+Shift 클릭은 스포이트가 아니다(조합 우선) → 펜으로 칠함
    await run({ type: 'color.setPrimary', color: { r: 200, g: 8, b: 248, a: 255 } });
    const c2 = await center(9, 9);
    await page.mouse.move(c2.x, c2.y);
    await page.keyboard.down('Alt');
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await page.keyboard.up('Alt');
    check('B18-2 Alt+Shift 클릭은 스포이트로 바뀌지 않음(펜으로 칠함)', (await px(9, 9)) === '#c808f8', await px(9, 9));
  }
  {
    const s = await S();
    const h0 = await hash();
    const a = await center(16, 16);
    await page.mouse.move(a.x, a.y);
    await page.keyboard.down('Space');
    await page.mouse.down();
    await page.mouse.move(a.x + 37, a.y + 23, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    const s1 = await S();
    check('B16-4 Space 끌기: pan만 바뀌고 셀 해시 그대로', (s1.view.panX !== s.view.panX || s1.view.panY !== s.view.panY) && (await hash()) === h0 && s1.view.zoom === s.view.zoom && s1.undoDepth === s.undoDepth, { before: s.view, after: s1.view });
    // 끈 거리만큼 문서가 따라왔는지: 끌기 전 (16,16) 중심이 이제 (a + 37, a + 23) 근처
    const c16 = await center(16, 16);
    check('B16-5 Space 끌기 이동량 = 포인터 이동량(±1 장치 화소)', Math.abs(c16.x - (a.x + 37)) <= 1 && Math.abs(c16.y - (a.y + 23)) <= 1, { c16, expect: { x: a.x + 37, y: a.y + 23 } });
    // 가운데 버튼 끌기
    const s2 = await S();
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(a.x - 20, a.y - 10, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    const s3 = await S();
    check('B16-6 가운데 버튼 끌기: pan만 바뀜', (s3.view.panX !== s2.view.panX || s3.view.panY !== s2.view.panY) && (await hash()) === h0, { before: s2.view, after: s3.view });
  }
  {
    const LEVELS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];
    const zs = [];
    const c = await center(20, 20);
    await page.mouse.move(c.x, c.y);
    const hv0 = (await S()).hover;
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(200); zs.push((await S()).view.zoom); }
    const hv1 = (await S()).hover;
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 100); await page.waitForTimeout(200); zs.push((await S()).view.zoom); }
    check('B17-1 휠 줌: 모두 ZOOM_LEVELS 값, 포인터 아래 화소 유지', zs.every((z) => LEVELS.includes(z)) && hv0 && hv1 && hv0.x === hv1.x && hv0.y === hv1.y, { zs, hv0, hv1 });
    // 키보드 줌은 같은 단계 규칙
    const z0 = (await S()).view.zoom;
    await page.keyboard.press('Equal');
    const z1 = (await S()).view.zoom;
    await page.keyboard.press('Minus');
    const z2 = (await S()).view.zoom;
    const next = LEVELS.find((z) => z > z0) ?? z0;
    check('B17-2 = / - 키 줌: 다음·이전 ZOOM_LEVELS', z1 === next && z2 === z0, { z0, z1, z2 });
  }

  // ── 4. 단축키 → 액션(B18) ──
  await away();
  await run({ type: 'document.new', options: { width: 32, height: 32 } });
  const keyResults = [];
  const press = async (key, probe, expect, label) => {
    const before = await probe();
    await page.keyboard.press(key);
    await page.waitForTimeout(30);
    const after = await probe();
    const ok = expect(before, after);
    keyResults.push({ key, label, ok, before, after });
  };
  const tool = async () => (await S()).tool;
  for (const [key, t] of [['KeyE', 'eraser'], ['KeyG', 'fill'], ['KeyI', 'eyedropper'], ['KeyL', 'line'], ['KeyU', 'rect'], ['Shift+KeyU', 'ellipse'], ['KeyM', 'select'], ['KeyV', 'move'], ['KeyB', 'pen']]) {
    await press(key, tool, (_b, a) => a === t, `tool ${t}`);
  }
  await press('KeyX', async () => { const s = await S(); return [s.primary, s.secondary]; }, (b, a) => a[0] === b[1] && a[1] === b[0], 'color.swap');
  const zoom = async () => (await S()).view.zoom;
  await press('Shift+Equal', zoom, (b, a) => a > b, 'zoomIn(+)');
  await press('Minus', zoom, (b, a) => a < b, 'zoomOut');
  await press('NumpadAdd', zoom, (b, a) => a > b, 'zoomIn numpad');
  await press('NumpadSubtract', zoom, (b, a) => a < b, 'zoomOut numpad');
  await run({ type: 'frame.add' });
  await run({ type: 'frame.add' });
  await run({ type: 'frame.select', index: 0 });
  const af = async () => (await S()).activeFrame;
  await press('Period', af, (b, a) => a === 1 && b === 0, 'frame.next .');
  await press('ArrowRight', af, (b, a) => a === 2, 'frame.next →');
  await press('ArrowRight', af, (b, a) => a === 0, 'frame.next → 끝에서 처음');
  await press('Comma', af, (b, a) => a === 2, 'frame.prev , 처음에서 끝');
  await press('ArrowLeft', af, (b, a) => a === 1, 'frame.prev ←');
  const playing = async () => (await S()).preview.playing;
  await press('Enter', playing, (b, a) => a === !b, 'preview.togglePlay');
  await press('Enter', playing, (b, a) => a === !b, 'preview.togglePlay 2');
  const ud = async () => { const s = await S(); return [s.undoDepth, s.redoDepth]; };
  await press('Control+KeyZ', ud, (b, a) => a[0] === b[0] - 1, 'undo');
  await press('Control+Shift+KeyZ', ud, (b, a) => a[0] === b[0] + 1, 'redo Ctrl+Shift+Z');
  await press('Control+KeyZ', ud, (b, a) => a[0] === b[0] - 1, 'undo 2');
  await press('Control+KeyY', ud, (b, a) => a[0] === b[0] + 1, 'redo Ctrl+Y');
  const sel = async () => JSON.stringify((await S()).selection);
  await press('Control+KeyA', sel, (b, a) => a === JSON.stringify({ x: 0, y: 0, w: 32, h: 32 }), 'selectAll');
  await press('Control+KeyD', sel, (b, a) => a === 'null', 'selection.clear Ctrl+D');
  await run({ type: 'selection.selectAll' });
  await press('Escape', sel, (b, a) => a === 'null', 'selection.clear Esc');
  // Delete·Backspace
  {
    const c = await center(3, 3);
    await page.mouse.click(c.x, c.y);
    await away();
    await run({ type: 'selection.set', rect: { x: 0, y: 0, w: 8, h: 8 } });
    await press('Delete', () => px(3, 3), (b, a) => b !== '#00000000' && a === '#00000000', 'selection.delete Delete');
    await page.mouse.click(c.x, c.y);
    await away();
    await press('Backspace', () => px(3, 3), (b, a) => b !== '#00000000' && a === '#00000000', 'selection.delete Backspace');
    await run({ type: 'selection.clear' });
  }
  const grid = async () => (await S()).view.showGrid;
  await press("Control+Quote", grid, (b, a) => a === !b, 'toggleGrid');
  await press("Control+Quote", grid, (b, a) => a === !b, 'toggleGrid 2');
  const onion = async () => (await S()).onion.enabled;
  await press('F3', onion, (b, a) => a === !b, 'onion.toggle');
  await press('F3', onion, (b, a) => a === !b, 'onion.toggle 2');
  const layers = async () => (await S()).layers.length;
  await press('Shift+KeyN', layers, (b, a) => a === b + 1, 'layer.add');
  const fr = async () => { const s = await S(); return [s.frames.length, s.tool, s.activeFrame]; };
  await press('Alt+KeyN', fr, (b, a) => a[0] === b[0] + 1 && a[1] === b[1] && a[2] === b[2] + 1, 'frame.duplicate Alt+N');
  // Ctrl+S: 내려받기 하나
  {
    const dl = page.waitForEvent('download', { timeout: 3000 }).then((d) => d.suggestedFilename()).catch(() => null);
    await page.keyboard.press('Control+KeyS');
    const name = await dl;
    const s = await S();
    keyResults.push({ key: 'Control+KeyS', label: 'file.save', ok: name === 'sprite.pxe.json' && s.dirty === false, after: { name, dirty: s.dirty } });
  }
  // Ctrl+O: 파일 선택 창
  {
    const fc = page.waitForEvent('filechooser', { timeout: 3000 }).catch(() => null);
    await page.keyboard.press('Control+KeyO');
    const chooser = await fc;
    keyResults.push({ key: 'Control+KeyO', label: 'file.open', ok: chooser !== null, after: { chooser: chooser !== null } });
    if (chooser) await chooser.setFiles([]);
    await page.waitForTimeout(100);
  }
  check('B18-3 단축키 표 전부(물리 키 code)', keyResults.every((r) => r.ok), keyResults.filter((r) => !r.ok).length ? keyResults.filter((r) => !r.ok) : keyResults.map((r) => `${r.key}:${r.label}`));

  // 한글 입력 상태(key가 자모)와 macOS Option 조합(key가 특수 문자)
  {
    await ev(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', key: 'ㄷ', bubbles: true, cancelable: true })));
    const t1 = await tool();
    const f0 = (await S()).frames.length;
    await ev(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyN', key: '˜', altKey: true, bubbles: true, cancelable: true })));
    const f1 = (await S()).frames.length;
    await ev(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', key: 'ㅠ', bubbles: true, cancelable: true })));
    check('B18-4 key가 자모·특수 문자여도 code로 판정', t1 === 'eraser' && f1 === f0 + 1 && (await tool()) === 'pen', { t1, frames: [f0, f1], t2: await tool() });
  }
  // 입력칸에서는 단축키 무시
  {
    const input = page.locator('input[data-action="color.setPrimary"]');
    const n = await input.count();
    await input.first().click();
    await page.keyboard.type('b');
    await page.keyboard.press('KeyE');
    const t = await tool();
    await input.first().fill('#08F8F8');
    await input.first().press('Enter');
    const prim = (await S()).primary;
    await input.first().fill('zz');
    await input.first().press('Enter');
    const inv = await input.first().getAttribute('aria-invalid');
    const prim2 = (await S()).primary;
    await page.mouse.click(5, 790);
    check('B18-5 입력칸에서 b·e 입력은 도구를 바꾸지 않음', n > 0 && t === 'pen', { n, tool: t });
    check('B1-1 hex 입력 #08F8F8 → primary #08f8f8, zz → aria-invalid, 값 유지', prim === '#08f8f8' && inv === 'true' && prim2 === '#08f8f8', { prim, inv, prim2 });
  }
  // 대화상자가 열린 동안 단축키 무시
  {
    await run({ type: 'tool.select', tool: 'pen' });
    const open = run({ type: 'file.exportPng' }); // 디버그 훅은 차단해야 한다
    const blocked = await open;
    await page.locator('[data-action="file.exportPng"]').click();
    await page.waitForSelector('[data-dialog="export-png"]');
    await page.keyboard.press('KeyE');
    const t = await tool();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(50);
    const closed = await page.locator('[data-dialog]').count();
    check('B27-1 대화상자가 열린 동안 E는 도구를 바꾸지 않고 Esc로 닫힘', t === 'pen' && closed === 0, { tool: t, dialogs: closed });
    check('B32-1 __pxe.run이 file.exportPng를 실행하지 않음', blocked.ok === false && /exportPng/.test(blocked.message ?? ''), blocked);
  }

  // ── 5. 문서 → 렌더러(B15·B20) ──
  await run({ type: 'document.new', options: { width: 32, height: 32 } });
  await away();
  const screenPx = async (x, y) => ev(([x, y]) => {
    const c = document.getElementById('pxe-canvas');
    const r = c.getBoundingClientRect();
    const p = window.__pxe.pixelToClient(x, y);
    const dx = Math.floor(((p.x - r.left) * c.width) / r.width);
    const dy = Math.floor(((p.y - r.top) * c.height) / r.height);
    const d = c.getContext('2d').getImageData(dx, dy, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  }, [x, y]);
  const waitFrame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  {
    // 아래 레이어 (10,10) 빨강, 위 레이어 (10,10) 파랑 불투명도 0.5
    await run({ type: 'color.setPrimary', color: { r: 255, g: 0, b: 0, a: 255 } });
    await ev(() => window.__pxe.stroke('pen', [{ x: 10, y: 10 }]));
    await run({ type: 'layer.add' });
    await run({ type: 'color.setPrimary', color: { r: 0, g: 0, b: 255, a: 255 } });
    await ev(() => window.__pxe.stroke('pen', [{ x: 10, y: 10 }, { x: 11, y: 10 }]));
    await run({ type: 'layer.setProps', props: { opacity: 0.5 } });
    await waitFrame();
    const comp = await ev(() => window.__pxe.getCompositePixel(10, 10));
    const scr = await screenPx(10, 10);
    const hex = '#' + scr.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');
    const near = (a, b) => Math.abs(parseInt(a.slice(1, 3), 16) - parseInt(b.slice(1, 3), 16)) <= 1 && Math.abs(parseInt(a.slice(3, 5), 16) - parseInt(b.slice(3, 5), 16)) <= 1 && Math.abs(parseInt(a.slice(5, 7), 16) - parseInt(b.slice(5, 7), 16)) <= 1;
    check('B15-1 렌더 화소 = 합성(레이어 순서·불투명도)', near(hex, comp), { comp, screen: hex });
    const s = await S();
    await run({ type: 'layer.setProps', layerId: s.activeLayerId, props: { visible: false } });
    await waitFrame();
    const scr2 = await screenPx(10, 10);
    const scr3 = await screenPx(11, 10);
    check('B15-2 숨긴 레이어는 화면에서 빠짐', scr2[0] === 255 && scr2[1] === 0 && scr2[2] === 0 && !(scr3[2] > 200), { at10: scr2, at11: scr3 });
    await run({ type: 'layer.setProps', layerId: s.activeLayerId, props: { visible: true } });
    // 숨긴 레이어에 그리기: 경고, 화소 그대로
    await run({ type: 'layer.setProps', layerId: s.activeLayerId, props: { visible: false } });
    const hh = await hash();
    const c = await center(20, 20);
    await page.mouse.click(c.x, c.y);
    await away();
    const s2 = await S();
    check('B5-10 숨긴 레이어에 펜: 화소 그대로, 경고 알림', (await hash()) === hh && /숨긴 레이어/.test(s2.notice ?? ''), { notice: s2.notice });
    await run({ type: 'layer.setProps', layerId: s.activeLayerId, props: { visible: true } });
  }
  {
    // 프레임: activeFrame 인덱스대로 그리고, 어니언 스킨은 셀을 바꾸지 않는다
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    await run({ type: 'color.setPrimary', color: { r: 8, g: 8, b: 8, a: 255 } });
    await ev(() => window.__pxe.stroke('pen', [{ x: 5, y: 5 }]));
    await run({ type: 'frame.add' });
    await ev(() => window.__pxe.stroke('pen', [{ x: 20, y: 20 }]));
    await waitFrame();
    const f1at55 = await screenPx(5, 5);
    const f1at2020 = await screenPx(20, 20);
    const hashes0 = await ev(() => [window.__pxe.celHash({ frame: 0 }), window.__pxe.celHash({ frame: 1 })]);
    await run({ type: 'onion.toggle' });
    await waitFrame();
    const onionAt55 = await screenPx(5, 5);
    const hashes1 = await ev(() => [window.__pxe.celHash({ frame: 0 }), window.__pxe.celHash({ frame: 1 })]);
    const png = await ev(() => window.__pxe.exportPng({ frame: 1 }));
    await run({ type: 'onion.toggle' });
    await run({ type: 'frame.select', index: 0 });
    await waitFrame();
    const f0at55 = await screenPx(5, 5);
    check('B15-3 activeFrame 인덱스대로 그림', f1at2020[0] === 8 && f1at55[0] !== 8 && f0at55[0] === 8, { f1at55, f1at2020, f0at55 });
    check('B20-1 어니언 켜면 이전 프레임이 빨강 틴트로 보이고 셀 해시는 그대로', onionAt55[0] > onionAt55[2] && onionAt55[0] !== f1at55[0] && JSON.stringify(hashes0) === JSON.stringify(hashes1), { before: f1at55, onion: onionAt55, hashes0, hashes1 });
    const hasTint = await page.evaluate(async (b64) => {
      // PNG를 디코딩해 (5,5)가 투명인지 본다(어니언 스킨이 내보내기에 들어가지 않음)
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      return Array.from(g.getImageData(5, 5, 1, 1).data);
    }, png);
    check('B23-1 어니언 켠 상태 PNG 내보내기에 어니언 없음', hasTint[3] === 0, hasTint);
  }
  await h.shot('qa-int-core-end');
  return results;
}
