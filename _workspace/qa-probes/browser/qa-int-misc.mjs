// 통합 검증(qa-inspector) 브라우저 시나리오 6: 화면 맞춤 줌, 디버그 훅 데이터 함수, 큰 문서 채우기, 프레임 버튼, 미리보기 배율.
const results = [];
const check = (id, pass, detail) => results.push({ id, pass: !!pass, detail });

export default async function (page) {
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const S = () => ev(() => window.__pxe.summary());
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const tick = () => page.evaluate(() => new Promise((r) => setTimeout(r, 50)));

  const s0 = await S();
  check('M1 시작 문서: 32×32 투명, 레이어 1·프레임 1(100ms), 팔레트 15색', s0.width === 32 && s0.layers.length === 1 && s0.frames.length === 1 && s0.frames[0].duration === 100 && s0.palette.length === 15 && (await ev(() => window.__pxe.alphaStats())).transparent === 1024, { frames: s0.frames, palette: s0.palette.length });

  // 화면 맞춤: 캔버스 영역 90% 안 가장 큰 줌
  const fits = [];
  for (const [w, h] of [[16, 16], [64, 64], [32, 40], [512, 512], [1, 1]]) {
    await run({ type: 'document.new', options: { width: w, height: h } });
    await tick();
    const r = await ev(() => { const c = document.getElementById('pxe-canvas'); return { dw: c.width, dh: c.height }; });
    const z = (await S()).view.zoom;
    const LEVELS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];
    const expect = LEVELS.filter((l) => w * l * 10 <= r.dw * 9 && h * l * 10 <= r.dh * 9).pop() ?? 1;
    const s = await S();
    fits.push({ w, h, z, expect, pan: [s.view.panX, s.view.panY] });
  }
  check('M2 새 문서마다 화면 맞춤 줌(90% 안 최대 ZOOM_LEVELS), pan 0', fits.every((f) => f.z === f.expect && f.pan[0] === 0 && f.pan[1] === 0), fits);

  // 512×512 전역·연속 채우기
  {
    await run({ type: 'document.new', options: { width: 512, height: 512 } });
    await run({ type: 'tool.select', tool: 'fill' });
    const t0 = Date.now();
    const r1 = await ev(() => window.__pxe.stroke('fill', [{ x: 100, y: 100 }]));
    const ms = Date.now() - t0;
    const a = await ev(() => window.__pxe.alphaStats());
    check('M3 512×512 연속 채우기가 오류 없이 끝나고 모든 화소가 칠해짐', r1.ok && a.opaque === 512 * 512, { r1, ms, a });
    await run({ type: 'tool.select', tool: 'pen' });
  }

  // 디버그 훅 데이터 함수: loadPalette·loadProject가 동기 디스패처에서 ok
  {
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    await ev(() => window.__pxe.stroke('pen', [{ x: 3, y: 3 }, { x: 6, y: 6 }]));
    const lp = await ev(() => window.__pxe.loadPalette('ff0000\n00ff00\nff0000\n', 'hex'));
    const pal = (await S()).palette;
    const text = await ev(() => window.__pxe.saveProject());
    const h0 = await ev(() => window.__pxe.celHash());
    await run({ type: 'document.new', options: { width: 8, height: 8 } });
    const lj = await ev((t) => window.__pxe.loadProject(t), text);
    const h1 = await ev(() => window.__pxe.celHash());
    const bad = await ev(() => window.__pxe.loadProject('{"format":"pixel-editor-project","version":9}'));
    const s = await S();
    check('M4 __pxe.loadPalette·loadProject 결과 ok, 중복 제거, 왕복 해시 같음, 높은 버전은 ok false·문서 그대로', lp.ok && JSON.stringify(pal) === JSON.stringify(['#ff0000', '#00ff00']) && lj.ok && h0 === h1 && bad.ok === false && s.width === 32, { lp, pal, lj, bad: bad.message, h0, h1 });
  }

  // 타임라인 프레임 버튼: 추가(빈 프레임)·복제·삭제·좌우 이동
  {
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    await ev(() => window.__pxe.stroke('pen', [{ x: 1, y: 1 }]));
    const tl = (a) => page.locator(`.pxe-timeline-panel [data-action="${a}"]`);
    await tl('frame.add').click();
    const s1 = await S();
    const empty = (await ev(() => window.__pxe.alphaStats())).opaque === 0;
    await tl('frame.duplicate').click();
    const s2 = await S();
    await tl('frame.move').first().click();
    const s3 = await S();
    await tl('frame.remove').click();
    const s4 = await S();
    check('M5 타임라인: 추가는 빈 프레임·활성, 복제는 다음 칸·활성, ← 이동은 활성 프레임을 따라감, 삭제', s1.frames.length === 2 && s1.activeFrame === 1 && empty && s2.frames.length === 3 && s2.activeFrame === 2 && s3.activeFrame === 1 && s3.frames[1].id === s2.frames[2].id && s4.frames.length === 2, { s1: s1.activeFrame, s2: s2.activeFrame, s3: [s3.activeFrame, s3.frames.map((f) => f.id)], s4: s4.frames.length });
    // 마지막 프레임 삭제 불가
    await run({ type: 'frame.remove' });
    const r = await run({ type: 'frame.remove' });
    check('M6 마지막 프레임은 삭제되지 않음', r.ok === false && (await S()).frames.length === 1, r);
  }

  // 미리보기 배율 버튼
  {
    const sizes = [];
    for (const sc of [1, 4, 2]) {
      await page.locator(`.pxe-preview-panel [data-scale="${sc}"]`).click();
      await tick();
      sizes.push(await ev(() => { const c = document.getElementById('pxe-preview-canvas'); return [c.width, c.height]; }));
    }
    check('M7 미리보기 1x·4x·2x = 32·128·64', JSON.stringify(sizes) === JSON.stringify([[32, 32], [128, 128], [64, 64]]), sizes);
    const hex = page.locator('.pxe-preview-hex');
    await hex.fill('#12AB34');
    await hex.press('Enter');
    const bg = (await S()).preview.background;
    check('M8 미리보기 배경 임의 hex(대문자) → 소문자 #12ab34', bg === '#12ab34', bg);
  }

  // 레이어 불투명도 100% 미만 → 시트 대화상자 경고(ui-dialogs#5)
  {
    await run({ type: 'layer.setProps', props: { opacity: 0.5 } });
    await page.locator('[data-action="file.exportSheet"]').click();
    await page.waitForSelector('[data-dialog="export-sheet"]');
    const w = await ev(() => document.querySelector('[data-dialog="export-sheet"] [data-field="translucency-warning"]')?.textContent ?? null);
    await page.keyboard.press('Escape');
    check('M9 보이는 레이어 불투명도 0.5 → 시트 대화상자에 반투명 경고', w !== null && w.includes('50%'), w);
  }
  return results;
}
