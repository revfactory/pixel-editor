// 통합 검증(qa-inspector) 브라우저 시나리오 5: UI → 저장소(B12·B14·B35), 패널 초점, 대화상자, 미리보기, 효과, 대칭, 참고 시나리오 일부.
const results = [];
const check = (id, pass, detail) => results.push({ id, pass: !!pass, detail });

const ACTION_TYPES = [
  'tool.select', 'toolOptions.set', 'color.setPrimary', 'color.setSecondary', 'color.swap', 'edit.undo', 'edit.redo',
  'selection.set', 'selection.selectAll', 'selection.clear', 'selection.delete', 'document.new', 'document.replace', 'document.rename',
  'layer.add', 'layer.remove', 'layer.move', 'layer.select', 'layer.setProps', 'frame.add', 'frame.duplicate', 'frame.remove', 'frame.move',
  'frame.select', 'frame.prev', 'frame.next', 'frame.setDuration', 'palette.add', 'palette.remove', 'palette.move', 'palette.update',
  'palette.set', 'view.set', 'view.zoomIn', 'view.zoomOut', 'view.toggleGrid', 'hover.set', 'onion.toggle', 'onion.set', 'preview.togglePlay',
  'preview.set', 'effects.set', 'outline.apply', 'colorReplace.apply', 'notice.show', 'notice.clear',
  'file.new', 'file.open', 'file.save', 'file.exportPng', 'file.exportSheet', 'palette.import', 'palette.export', 'autosave.restore', 'autosave.discard',
];

export default async function (page) {
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const S = () => ev(() => window.__pxe.summary());
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const hash = (at) => ev((at) => window.__pxe.celHash(at), at);
  const stroke = (tool, pts, opts) => ev(([t, p, o]) => window.__pxe.stroke(t, p, o), [tool, pts, opts]);
  const center = (x, y) => ev(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
  const away = () => page.mouse.move(3, 3);
  const active = () => ev(() => { const a = document.activeElement; return a ? `${a.tagName}.${a.className}` : null; });

  // ── 툴바(ui-shell#3) ──
  {
    const tools = await ev(() => Array.from(document.querySelectorAll('[data-tool]')).map((b) => b.getAttribute('data-tool')));
    const bad = [];
    for (const t of tools) {
      await page.locator(`[data-tool="${t}"]`).click();
      const s = await S();
      const pressed = await ev(() => Array.from(document.querySelectorAll('[data-tool]')).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-tool')));
      if (s.tool !== t || pressed.length !== 1 || pressed[0] !== t) bad.push({ t, tool: s.tool, pressed });
    }
    check('U1 모든 data-tool 버튼(9개)이 state.tool과 aria-pressed를 바꿈', tools.length === 9 && bad.length === 0, { tools, bad });
    await page.locator('[data-tool="pen"]').click();
  }
  // ── data-action 값(ui-shell#4, B35) ──
  {
    const acts = await ev(() => Array.from(new Set(Array.from(document.querySelectorAll('[data-action]')).map((e) => e.getAttribute('data-action')))));
    const unknown = acts.filter((a) => !ACTION_TYPES.includes(a));
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    const undoDisabled = await ev(() => document.querySelector('[data-action="edit.undo"]').disabled);
    check('U2 화면의 모든 data-action 값이 Action type, 기록이 없으면 실행 취소 버튼 disabled', unknown.length === 0 && undoDisabled === true, { count: acts.length, unknown, undoDisabled });
  }
  // ── 상태 표시줄(ui-shell#5) ──
  {
    const c = await center(7, 9);
    await page.mouse.move(c.x, c.y);
    const segs = await ev(() => Array.from(document.querySelectorAll('.pxe-status-seg')).map((s) => s.textContent));
    const s = await S();
    check('U3 상태 표시줄: 도구·커서 좌표·줌·레이어·프레임', segs[0] === '펜' && segs[1] === '7, 9' && segs[2] === `${s.view.zoom}x` && segs[3] === '레이어 1' && segs[4] === '1/1', segs);
    await away();
  }
  // ── 팔레트 견본·편집 버튼(ui-color-palette#3·4·5) ──
  {
    const sw = page.locator('[data-index="8"]').first();
    await sw.click();
    const p1 = (await S()).primary;
    await ev(() => { window.__qaCtx2 = []; window.addEventListener('contextmenu', (e) => window.__qaCtx2.push(e.defaultPrevented)); });
    await page.locator('[data-index="9"]').first().click({ button: 'right' });
    const s2 = await S();
    const ctx = await ev(() => window.__qaCtx2);
    check('U4 견본 왼쪽 클릭 → primary, 오른쪽 클릭 → secondary, 브라우저 메뉴 막음', p1 === '#08f8f8' && s2.secondary === '#c808f8' && ctx.length > 0 && ctx.every(Boolean), { p1, secondary: s2.secondary, ctx });
    await run({ type: 'color.setPrimary', color: { r: 1, g: 2, b: 3, a: 255 } });
    const n0 = (await S()).palette.length;
    await page.locator('[data-action="palette.add"]').click();
    const n1 = (await S()).palette.length;
    await page.locator('[data-action="palette.add"]').click();
    const s3 = await S();
    // 마지막 견본이 선택됨 → ←
    const before = s3.palette.slice();
    await page.locator('[data-action="palette.move"]').first().click();
    const moved = (await S()).palette;
    await page.locator('[data-action="palette.remove"]').click();
    const removed = (await S()).palette;
    await page.keyboard.press('Control+KeyZ');
    await page.keyboard.press('Control+KeyZ');
    await page.keyboard.press('Control+KeyZ');
    const restored = (await S()).palette;
    const swatchCount = await ev(() => document.querySelectorAll('[data-index]').length);
    check('U5 팔레트 추가(중복은 알림만)·←·삭제가 바뀌고 실행 취소로 되돌아감', n1 === n0 + 1 && s3.palette.length === n1 && /이미 팔레트/.test(s3.notice ?? '') && moved[moved.length - 2] === '#010203' && removed.length === n1 - 1 && restored.length === n0, { n0, n1, notice: s3.notice, moved: moved.slice(-2), removed: removed.length, restored: restored.length });
    await run({ type: 'palette.set', colors: [{ r: 1, g: 1, b: 1, a: 255 }, { r: 2, g: 2, b: 2, a: 255 }, { r: 3, g: 3, b: 3, a: 255 }] });
    const swatches = await ev(() => document.querySelectorAll('[data-index]').length);
    check('U6 palette.set 뒤 견본 DOM 수 = 팔레트 길이', swatches === 3, { swatches, before: swatchCount });
    await page.keyboard.press('Control+KeyZ');
  }
  // ── 레이어 패널(ui-layers-timeline#3·4) ──
  {
    await page.locator('[data-action="layer.add"]').first().click();
    await page.locator('[data-action="layer.add"]').first().click();
    const s1 = await S();
    const rows1 = await ev(() => Array.from(document.querySelectorAll('[data-layer-id]')).map((r) => r.getAttribute('data-layer-id')));
    await page.locator('.pxe-layer-buttons [data-action="layer.move"]').nth(1).click(); // 아래로
    const s2 = await S();
    const rows2 = await ev(() => Array.from(document.querySelectorAll('[data-layer-id]')).map((r) => r.getAttribute('data-layer-id')));
    await page.locator('.pxe-layer-buttons [data-action="layer.remove"]').click();
    const s3 = await S();
    await page.keyboard.press('Control+KeyZ');
    await page.keyboard.press('Control+KeyZ');
    const s4 = await S();
    check('U7 레이어 추가·아래로·삭제, 행 순서(맨 위 먼저), 실행 취소', s1.layers.length === 3 && JSON.stringify(rows1) === JSON.stringify(s1.layers.map((l) => l.id).reverse()) && JSON.stringify(rows2) === JSON.stringify(s2.layers.map((l) => l.id).reverse()) && s2.activeLayerIndex === 1 && s3.layers.length === 2 && s4.layers.length === 3 && JSON.stringify(s4.layers) === JSON.stringify(s1.layers), { rows1, rows2, s3: s3.layers.length, s4: s4.layers.map((l) => l.id), s1: s1.layers.map((l) => l.id) });
    // 이름 바꾸기
    const id = s4.activeLayerId;
    await page.locator(`[data-layer-id="${id}"] .pxe-layer-name`).dblclick();
    // 입력칸이 열리면 이름 전체가 선택되어 있다(macOS에서 Ctrl+A는 줄 처음으로 가므로 쓰지 않는다)
    await page.keyboard.type('몸');
    await page.keyboard.press('Enter');
    const n1 = (await S()).layers.find((l) => l.id === id).name;
    await page.locator(`[data-layer-id="${id}"] .pxe-layer-name`).dblclick();
    await page.keyboard.type('xx');
    await page.keyboard.press('Escape');
    const s5 = await S();
    const n2 = s5.layers.find((l) => l.id === id).name;
    check('U8 이름 입력 Enter는 바꾸고 Esc는 유지(Esc가 선택 해제로 번지지 않음)', n1 === '몸' && n2 === '몸', { n1, n2 });
  }
  // ── 타임라인(ui-layers-timeline#5·6) ──
  {
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    for (let i = 0; i < 5; i++) await page.locator('.pxe-timeline-panel [data-action="frame.duplicate"]').click();
    const s1 = await S();
    const cells = await ev(() => Array.from(document.querySelectorAll('[data-frame]')).map((c) => c.getAttribute('data-frame')));
    await page.locator('[data-frame="2"]').click();
    const af = (await S()).activeFrame;
    const dur = page.locator('.pxe-timeline-duration');
    await dur.fill('120');
    await dur.press('Enter');
    const s2 = await S();
    await page.locator('.pxe-timeline-onion').click();
    const on1 = (await S()).onion.enabled;
    await page.locator('.pxe-timeline-panel [data-action="preview.togglePlay"]').click();
    const pl = (await S()).preview.playing;
    await page.locator('.pxe-timeline-panel [data-action="preview.togglePlay"]').click();
    await page.locator('.pxe-timeline-onion').click();
    check('U9 프레임 칸 수 = 프레임 수(data-frame 0부터), 칸 클릭 → activeFrame, 시간 입력 → setDuration, 어니언·재생 버튼', s1.frames.length === 6 && JSON.stringify(cells) === JSON.stringify(['0', '1', '2', '3', '4', '5']) && af === 2 && s2.frames[2].duration === 120 && on1 === true && pl === true, { frames: s1.frames.length, cells, af, dur: s2.frames.map((f) => f.duration), on1, pl });
    await run({ type: 'frame.setDuration', index: 2, ms: 100 });
  }
  // ── 미리보기(ui-preview-effects#2~5) ──
  {
    await run({ type: 'frame.select', index: 0 });
    for (let i = 0; i < 6; i++) await stroke('pen', [{ x: i, y: 0 }]), await run({ type: 'frame.next' });
    const pv = await ev(() => { const c = document.getElementById('pxe-preview-canvas'); return { w: c.width, h: c.height, r: getComputedStyle(c).imageRendering, sm: c.getContext('2d').imageSmoothingEnabled }; });
    check('U10 미리보기 캔버스 64×64(배율 2), pixelated, smoothing false', pv.w === 64 && pv.h === 64 && pv.r === 'pixelated' && pv.sm === false, pv);
    await page.locator('.pxe-preview-panel [data-background="#081818"]').click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const bgPx = await ev(() => Array.from(document.getElementById('pxe-preview-canvas').getContext('2d').getImageData(40, 40, 1, 1).data));
    check('U11 배경 #081818 → 투명 화소 위치의 미리보기 화소 (8,24,24)', bgPx[0] === 8 && bgPx[1] === 24 && bgPx[2] === 24, bgPx);
    const hashes0 = await ev(() => window.__pxe.summary().frames.map((_f, i) => window.__pxe.celHash({ frame: i })));
    const af0 = (await S()).activeFrame;
    await page.keyboard.press('Enter');
    const seq = await page.evaluate(async () => {
      const out = [];
      const t0 = performance.now();
      while (performance.now() - t0 < 1300) {
        out.push([Math.round(performance.now() - t0), window.__pxe.summary().preview.frame]);
        await new Promise((r) => setTimeout(r, 15));
      }
      return out;
    });
    await page.keyboard.press('Enter');
    const order = [];
    for (const [, f] of seq) if (order[order.length - 1] !== f) order.push(f);
    const hashes1 = await ev(() => window.__pxe.summary().frames.map((_f, i) => window.__pxe.celHash({ frame: i })));
    const af1 = (await S()).activeFrame;
    check('U12 프레임 6개·100ms 재생: currentFrame 0→5 순서, 다시 0', JSON.stringify(order.slice(0, 7)) === JSON.stringify([0, 1, 2, 3, 4, 5, 0]), { order, first: seq.slice(0, 3), t: seq.filter((_, i) => i % 7 === 0).slice(0, 14) });
    check('U13 재생 중 activeFrame·셀 그대로', af0 === af1 && JSON.stringify(hashes0) === JSON.stringify(hashes1), { af0, af1 });
  }
  // ── 효과: 외곽선 버튼 = outline.apply(ui-preview-effects#6), 참고 시나리오 4·5·8 ──
  {
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    await run({ type: 'toolOptions.set', patch: { shapeFilled: true } });
    await run({ type: 'color.setPrimary', color: { r: 0xf8, g: 0xe8, b: 0xc8, a: 255 } });
    await stroke('ellipse', [{ x: 8, y: 6 }, { x: 22, y: 24 }]);
    const base = await ev(() => window.__pxe.celCopy());
    await page.locator('[data-action="outline.apply"]').click();
    const hBtn = await hash();
    await page.keyboard.press('Control+KeyZ');
    await run({ type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: { r: 8, g: 8, b: 8, a: 255 } }, scope: 'cel' });
    const hRun = await hash();
    check('U14 외곽선 적용 버튼 = 같은 설정 outline.apply 결과(celHash)', hBtn === hRun, { hBtn, hRun });
    const one = await ev(() => window.__pxe.celCopy());
    await run({ type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: { r: 8, g: 248, b: 248, a: 255 } }, scope: 'cel' });
    const two = await ev(() => window.__pxe.celCopy());
    const A = (b, x, y) => (x < 0 || y < 0 || x >= 32 || y >= 32 ? 0 : b.data[(y * 32 + x) * 4 + 3]);
    const C = (b, x, y) => b.data.slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4).join(',');
    let blackBad = 0, cyanBad = 0, blackN = 0, cyanN = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      if (C(one, x, y) === '8,8,8,255') {
        blackN++;
        if (A(base, x, y) !== 0 || !(A(base, x + 1, y) || A(base, x - 1, y) || A(base, x, y + 1) || A(base, x, y - 1))) blackBad++;
      }
      if (C(two, x, y) === '8,248,248,255') {
        cyanN++;
        if (A(one, x, y) !== 0 || ![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => C(one, x + dx, y + dy) === '8,8,8,255')) cyanBad++;
      }
    }
    check('U15 참고 시나리오 4·5: 검정 외곽선은 원래 투명이고 실루엣과 4방향 맞닿음, 시안은 검정 바깥에만', blackN > 0 && cyanN > 0 && blackBad === 0 && cyanBad === 0, { blackN, cyanN, blackBad, cyanBad });
    const cc0 = await ev(() => window.__pxe.colorCounts());
    await run({ type: 'colorReplace.apply', from: { r: 8, g: 248, b: 248, a: 255 }, to: { r: 200, g: 8, b: 248, a: 255 }, scope: 'all' });
    const cc1 = await ev(() => window.__pxe.colorCounts());
    const others = Object.keys(cc0).filter((k) => k !== '#08f8f8').every((k) => cc0[k] === cc1[k]);
    check('U16 참고 시나리오 8: 색 교체 뒤 다른 색 화소 수 그대로, 시안 수 = 마젠타 수', others && cc1['#08f8f8'] === undefined && cc1['#c808f8'] === cc0['#08f8f8'], { cc0, cc1 });
    // fix-outline-clipped#6: (0,0)만 칠하고 Ctrl+A → 바깥쪽 4이웃 외곽선 → warn, 2
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    await stroke('pen', [{ x: 0, y: 0 }]);
    await away();
    await page.keyboard.press('Control+KeyA');
    await page.locator('[data-action="outline.apply"]').click();
    const s = await S();
    const color = await ev(() => document.querySelector('.pxe-status-notice').style.color);
    check('U17 (0,0) + Ctrl+A + 바깥쪽 4이웃 외곽선 → warn 알림에 잘린 수 2', /2화소/.test(s.notice ?? '') && /잘렸/.test(s.notice ?? '') && /warn/.test(color), { notice: s.notice, color });
    await run({ type: 'selection.clear' });
  }
  // ── 패널 초점(fix-panel-focus#4~7) ──
  {
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    await run({ type: 'frame.add' });
    await run({ type: 'frame.select', index: 0 });
    const range = page.locator('.pxe-layer-opacity-range');
    const box = await range.boundingBox();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    const sA = await S();
    const focusAfterDrag = await active();
    await page.keyboard.press('ArrowRight');
    const sB = await S();
    check('U18 불투명도 슬라이더를 마우스로 끈 뒤 → : 다음 프레임, 불투명도·undoDepth 그대로', sA.layers[0].opacity < 1 && sB.activeFrame === 1 && sB.layers[0].opacity === sA.layers[0].opacity && sB.undoDepth === sA.undoDepth, { opacity: [sA.layers[0].opacity, sB.layers[0].opacity], af: sB.activeFrame, undo: [sA.undoDepth, sB.undoDepth], focusAfterDrag });
    const u0 = (await S()).undoDepth;
    await page.locator('.pxe-layer-visible').first().click();
    const v1 = (await S()).layers[0].visible;
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    const s2 = await S();
    check('U19 보이기 체크박스 클릭 뒤 Space: visible 다시 바뀌지 않음, undoDepth +1', v1 === false && s2.layers[0].visible === false && s2.undoDepth === u0 + 1, { v1, v2: s2.layers[0].visible, undo: [u0, s2.undoDepth] });
    await page.keyboard.press('Control+KeyZ');
    // 키보드로 슬라이더에 초점 → →는 불투명도 +1%
    await range.focus();
    const o0 = (await S()).layers[0].opacity;
    await page.keyboard.press('ArrowRight');
    const o1 = (await S()).layers[0].opacity;
    check('U20 키보드 초점 슬라이더에서 → 는 불투명도 1% 증가', Math.round((o1 - o0) * 100) === 1, { o0, o1 });
    await page.mouse.click(5, 795);
    // 마우스로 select를 바꾼 경우 흉내: pointerdown → 값 바꿈 → change(키 입력 없음)
    const simulate = (sel, value) => ev(([sel, value]) => {
      const el = document.querySelector(sel);
      el.focus();
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      return new Promise((r) => setTimeout(() => r(document.activeElement === el), 50));
    }, [sel, value]);
    await run({ type: 'tool.select', tool: 'eraser' });
    const onionKept = await simulate('.pxe-timeline-onion-count', '2');
    await page.keyboard.press('KeyB');
    const t1 = (await S()).tool;
    check('U21 어니언 장 수 select를 마우스로 바꾼 뒤 B → pen', !onionKept && t1 === 'pen', { onionKept, tool: t1 });
    await run({ type: 'tool.select', tool: 'eraser' });
    const effKept = await simulate('select[name="outline-placement"]', 'inside');
    await page.keyboard.press('KeyB');
    const t2 = (await S()).tool;
    const placement = await ev(() => document.querySelector('select[name="outline-placement"]').value);
    check('U22 효과 패널 select(외곽선 위치)를 마우스로 바꾼 뒤 B → pen (같은 종류의 초점 문제)', !effKept && t2 === 'pen', { effKept, tool: t2, placement });
    await page.mouse.click(5, 795);
  }
  // ── 대화상자(ui-dialogs#3·4·6) ──
  {
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    await stroke('pen', [{ x: 1, y: 1 }]);
    await page.locator('[data-action="file.new"]').click();
    await page.waitForSelector('[data-dialog="confirm"]');
    await page.locator('[data-dialog="confirm"] [data-dialog-button="cancel"]').click();
    const gone = await page.locator('[data-dialog]').count();
    const s1 = await S();
    await page.locator('[data-action="file.new"]').click();
    await page.waitForSelector('[data-dialog="confirm"]');
    await page.locator('[data-dialog="confirm"] [data-dialog-button="ok"]').click();
    await page.waitForSelector('[data-dialog="new-document"]');
    const presets = await ev(() => Array.from(document.querySelectorAll('[data-dialog="new-document"] button')).map((b) => b.textContent));
    await page.locator('[data-dialog="new-document"] button', { hasText: /^24/ }).first().click();
    const inputs = page.locator('[data-dialog="new-document"] input[type="number"]');
    const w0 = await inputs.nth(0).inputValue();
    await inputs.nth(0).fill('0');
    const okDisabled = await ev(() => document.querySelector('[data-dialog="new-document"] [data-dialog-button="ok"]').disabled);
    await inputs.nth(0).fill('24');
    await page.locator('[data-dialog="new-document"] [data-dialog-button="ok"]').click();
    const s2 = await S();
    check('U23 확인 대화상자 취소 → 문서 그대로·대화상자 제거, 확인 → 새 문서 대화상자, 24 프리셋 → 24×24, 너비 0이면 확인 disabled', gone === 0 && s1.undoDepth === 1 && s2.width === 24 && s2.height === 24 && okDisabled === true && w0 === '24' && s2.undoDepth === 0 && s2.dirty === false, { presets, w0, okDisabled, size: [s2.width, s2.height] });
    await page.locator('[data-action="file.exportSheet"]').click();
    await page.waitForSelector('[data-dialog="export-sheet"]');
    const engines = await ev(() => document.querySelector('[data-dialog="export-sheet"] [data-field="engine-settings"]').textContent);
    await page.keyboard.press('Escape');
    check('U24 엔진 설정 표 문구', ['Point (no filter)', 'Nearest', 'pixelArt: true', "'nearest'"].every((t) => engines.includes(t)), null);
  }
  // ── 좌우 대칭(F-symmetry, B9) ──
  {
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    await run({ type: 'tool.select', tool: 'pen' });
    await page.locator('[data-option="symmetry"] button').click();
    const sym = (await S()).toolOptions.symmetry;
    const a = await center(3, 5);
    const b = await center(8, 10);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 9 });
    await page.mouse.up();
    await away();
    const c1 = await ev(() => window.__pxe.celCopy());
    let asym = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      const p = c1.data[(y * 32 + x) * 4 + 3] > 0;
      const q = c1.data[(y * 32 + (31 - x)) * 4 + 3] > 0;
      if (p !== q) asym++;
    }
    const s1 = await S();
    await page.keyboard.press('Control+KeyZ');
    const empty = (await ev(() => window.__pxe.alphaStats())).opaque === 0;
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const axisPx = await ev(() => {
      const c = document.getElementById('pxe-canvas');
      const r = c.getBoundingClientRect();
      const p15 = window.__pxe.pixelToClient(15, 20);
      const p16 = window.__pxe.pixelToClient(16, 20);
      const mid = (p15.x + p16.x) / 2;
      const dx = Math.floor(((mid - r.left) * c.width) / r.width);
      const dy = Math.floor(((p15.y - r.top) * c.height) / r.height);
      return Array.from(c.getContext('2d').getImageData(dx - 1, dy, 1, 1).data).concat(Array.from(c.getContext('2d').getImageData(dx, dy, 1, 1).data));
    });
    check('U25 대칭 켜고 펜 획: 좌우 대칭(x\' = 31 - x), 실행 취소 한 번에 함께, 축 세로선 표시', sym === true && asym === 0 && s1.undoDepth === 1 && empty && axisPx[2] > 150 && axisPx[1] > 150, { sym, asym, undo: s1.undoDepth, empty, axisPx });
    await page.locator('[data-option="symmetry"] button').click();
  }
  return results;
}
