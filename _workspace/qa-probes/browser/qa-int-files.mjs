// 통합 검증(qa-inspector) 브라우저 시나리오 2: 문서 → 내보내기(B23·B24·B36), 저장 ↔ 불러오기(B25), 팔레트 파일(B26),
// 파일 액션 → 대화상자(B13·B27), 브라우저 파일(B28). 실제 UI 버튼·Enter·파일 선택 창으로 실행하고 내려받은 파일을 검사한다.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const dlDir = path.join(root, '_workspace', 'tmp', 'qa-int', 'dl');
mkdirSync(dlDir, { recursive: true });
const results = [];
const check = (id, pass, detail) => results.push({ id, pass: !!pass, detail });

function pngChunks(buf) {
  const out = [];
  let i = 8;
  while (i < buf.length) {
    const len = buf.readUInt32BE(i);
    out.push(buf.toString('latin1', i + 4, i + 8));
    i += 12 + len;
  }
  return out;
}

export default async function (page) {
  const { decode } = await import(pathToFileURL(path.join(root, 'node_modules', 'fast-png', 'lib', 'index.js')).href);
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const S = () => ev(() => window.__pxe.summary());
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const stroke = (tool, pts, opts) => ev(([t, p, o]) => window.__pxe.stroke(t, p, o), [tool, pts, opts]);
  const allHashes = () => ev(() => {
    const s = window.__pxe.summary();
    const out = [];
    s.layers.forEach((l) => s.frames.forEach((_f, fi) => out.push(window.__pxe.celHash({ layer: l.id, frame: fi }))));
    return out;
  });
  const saveDownload = async (d) => {
    const name = d.suggestedFilename();
    const p = path.join(dlDir, name);
    await d.saveAs(p);
    return { name, path: p };
  };
  const collectDownloads = async (n, action, ms = 4000) => {
    const got = [];
    const handler = (d) => got.push(d);
    page.on('download', handler);
    await action();
    const t0 = Date.now();
    while (got.length < n && Date.now() - t0 < ms) await page.waitForTimeout(50);
    await page.waitForTimeout(300);
    page.off('download', handler);
    const saved = [];
    for (const d of got) saved.push(await saveDownload(d));
    return saved;
  };

  // ── 준비: 이름에 금지 문자, 레이어 3개(맨 위 숨김), 프레임 3개, 프레임 시간 다르게 ──
  await run({ type: 'document.new', options: { width: 32, height: 32 } });
  await run({ type: 'document.rename', name: 'hero/run:1' });
  await run({ type: 'color.setPrimary', color: { r: 8, g: 8, b: 8, a: 255 } });
  await run({ type: 'toolOptions.set', patch: { shapeFilled: true } });
  await stroke('rect', [{ x: 10, y: 10 }, { x: 15, y: 15 }]);
  await run({ type: 'layer.add' });
  await run({ type: 'color.setPrimary', color: { r: 8, g: 248, b: 248, a: 255 } });
  await stroke('pen', [{ x: 12, y: 12 }]);
  await run({ type: 'layer.add' });
  await run({ type: 'color.setPrimary', color: { r: 200, g: 8, b: 248, a: 255 } });
  await stroke('pen', [{ x: 14, y: 14 }]);
  const s0 = await S();
  await run({ type: 'layer.setProps', layerId: s0.activeLayerId, props: { visible: false, name: '숨김 장식' } });
  await run({ type: 'frame.duplicate' });
  await run({ type: 'frame.setDuration', ms: 120 });
  await run({ type: 'frame.duplicate' });
  await run({ type: 'layer.select', layerId: s0.layers[0].id });
  await run({ type: 'color.setPrimary', color: { r: 248, g: 216, b: 8, a: 255 } });
  await stroke('pen', [{ x: 20, y: 20 }, { x: 22, y: 20 }]);
  await run({ type: 'palette.add', color: { r: 0x12, g: 0x34, b: 0x56, a: 255 } });
  // 반투명 색을 팔레트에 넣는다(.hex·.gpl은 알파를 버린다)
  await run({ type: 'palette.add', color: { r: 0x12, g: 0x34, b: 0x57, a: 128 } });
  const sReady = await S();

  // ── 1. 시트 내보내기: 대화상자를 열고 바로 Enter ──
  await page.locator('[data-action="file.exportSheet"]').click();
  await page.waitForSelector('[data-dialog="export-sheet"]');
  const dialogInfo = await ev(() => ({
    size: document.querySelector('[data-dialog="export-sheet"] [data-field="size"]')?.textContent,
    names: document.querySelector('[data-dialog="export-sheet"] [data-field="frame-names"]')?.textContent,
    focus: document.activeElement?.tagName + ':' + (document.activeElement?.dataset?.field ?? ''),
    phaser: document.querySelector('[data-dialog="export-sheet"] [data-field="engine-settings"]')?.textContent.includes('generateFrameNames'),
  }));
  const sheetFiles = await collectDownloads(2, () => page.keyboard.press('Enter'));
  const dialogsLeft = await page.locator('[data-dialog]').count();
  const pngF = sheetFiles.find((f) => f.name.endsWith('.png'));
  const jsonF = sheetFiles.find((f) => f.name.endsWith('.json'));
  check('B24-1 시트 대화상자 열고 바로 Enter → 닫히고 PNG·JSON 두 파일', sheetFiles.length === 2 && pngF && jsonF && dialogsLeft === 0, { files: sheetFiles.map((f) => f.name), dialogInfo, dialogsLeft });
  if (pngF && jsonF) {
    const pngBuf = readFileSync(pngF.path);
    const img = decode(pngBuf);
    const json = JSON.parse(readFileSync(jsonF.path, 'utf8'));
    const hookSheet = await ev(() => window.__pxe.exportSheet({ scale: 1 }));
    check('B36-1 파일 이름 줄기: hero_run_1-sheet.png/.json, meta.image = PNG 이름, frames[].filename = "hero_run_1 i.png"', pngF.name === 'hero_run_1-sheet.png' && jsonF.name === 'hero_run_1-sheet.json' && json.meta.image === pngF.name && json.frames.every((f, i) => f.filename === `hero_run_1 ${i}.png`), { png: pngF.name, json: jsonF.name, image: json.meta.image, filenames: json.frames.map((f) => f.filename) });
    check('B24-2 대화상자 결과 크기 = 실제 PNG 크기 = meta.size', dialogInfo.size === `${img.width} × ${img.height}` && json.meta.size.w === img.width && json.meta.size.h === img.height && img.width === 96 && img.height === 32, { dialog: dialogInfo.size, png: [img.width, img.height], meta: json.meta.size });
    check('B21-1 PNG 8비트 RGBA, 청크 IHDR·IDAT·IEND만', img.depth === 8 && img.channels === 4 && pngChunks(pngBuf).every((c) => ['IHDR', 'IDAT', 'IEND'].includes(c)), { depth: img.depth, channels: img.channels, chunks: pngChunks(pngBuf) });
    const inside = json.frames.every((f) => f.frame.x >= 0 && f.frame.y >= 0 && f.frame.x + f.frame.w <= img.width && f.frame.y + f.frame.h <= img.height);
    const durations = json.frames.map((f) => f.duration);
    check('B23-2 JSON 프레임 좌표가 PNG 안, duration = 프레임 시간', inside && JSON.stringify(durations) === JSON.stringify(sReady.frames.map((f) => f.duration)), { durations, frames: sReady.frames });
    // 각 프레임 칸이 합성 결과와 같다(숨긴 레이어 제외)
    const mism = [];
    for (let fi = 0; fi < json.frames.length; fi++) {
      const f = json.frames[fi].frame;
      const comp = await ev((fi) => {
        const out = [];
        for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) out.push(window.__pxe.getCompositePixel(x, y, fi));
        return out;
      }, fi);
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
        const i = ((f.y + y) * img.width + (f.x + x)) * 4;
        const d = img.data;
        const hex = '#' + [d[i], d[i + 1], d[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('') + (d[i + 3] === 255 ? '' : d[i + 3].toString(16).padStart(2, '0'));
        const expect = comp[y * 32 + x];
        if (hex !== expect) mism.push({ fi, x, y, png: hex, comp: expect });
      }
    }
    const magenta = (() => { let n = 0; for (let i = 0; i < img.data.length; i += 4) if (img.data[i] === 200 && img.data[i + 1] === 8 && img.data[i + 2] === 248) n++; return n; })();
    check('B23-3 시트 PNG 프레임 칸 = 합성 결과, 숨긴 레이어 색 없음', mism.length === 0 && magenta === 0, { mismatches: mism.slice(0, 5), count: mism.length, magenta });
    check('B24-3 UI 시트 PNG 바이트 = __pxe.exportSheet PNG', Buffer.from(hookSheet.png, 'base64').equals(pngBuf), { hookLen: hookSheet.png.length });
    check('B27-2 시트 대화상자: Phaser 안내 generateFrameNames, 프레임 이름 범위', dialogInfo.phaser === true && dialogInfo.names === '프레임 이름: hero_run_1 0.png ~ hero_run_1 2.png', dialogInfo);
  }

  // ── 2. PNG 내보내기: 바로 Enter, 배율 2 ──
  {
    await page.locator('[data-action="file.exportPng"]').click();
    await page.waitForSelector('[data-dialog="export-png"]');
    const f1 = await collectDownloads(1, () => page.keyboard.press('Enter'));
    await page.locator('[data-action="file.exportPng"]').click();
    await page.waitForSelector('[data-dialog="export-png"]');
    await page.selectOption('[data-dialog="export-png"] select[data-field="scale"]', '2');
    const size2 = await ev(() => document.querySelector('[data-dialog="export-png"] [data-field="size"]')?.textContent);
    // select가 바뀐 뒤 초점이 select에 있는 상태에서 Enter
    const f2 = await collectDownloads(1, () => page.keyboard.press('Enter'));
    const img1 = f1[0] ? decode(readFileSync(f1[0].path)) : null;
    const img2 = f2[0] ? decode(readFileSync(f2[0].path)) : null;
    const hook2 = await ev(() => window.__pxe.exportPng({ scale: 2 }));
    check('B24-4 PNG 대화상자 바로 Enter → hero_run_1.png 32×32', f1.length === 1 && f1[0].name === 'hero_run_1.png' && img1 && img1.width === 32, { files: f1.map((f) => f.name), size: img1 && [img1.width, img1.height] });
    check('B24-5 배율 2 → hero_run_1@2x.png 64×64, 대화상자 표시 크기 같음, 훅 결과와 바이트 같음', f2.length === 1 && f2[0].name === 'hero_run_1@2x.png' && img2 && img2.width === 64 && img2.height === 64 && size2 === '64 × 64' && Buffer.from(hook2, 'base64').equals(readFileSync(f2[0].path)), { files: f2.map((f) => f.name), size: img2 && [img2.width, img2.height], size2 });
    if (img1 && img2) {
      // 최근접 확대: (X,Y) = 원본 (floor(X/2), floor(Y/2))
      let bad = 0;
      for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) for (let k = 0; k < 4; k++) if (img2.data[(y * 64 + x) * 4 + k] !== img1.data[((y >> 1) * 32 + (x >> 1)) * 4 + k]) bad++;
      check('B23-4 배율 2 결과 = 최근접 확대', bad === 0, { bad });
    }
  }

  // ── 3. 반투명 경고 ──
  {
    await run({ type: 'layer.setProps', layerId: sReady.layers[1].id, props: { opacity: 0.5 } });
    await page.locator('[data-action="file.exportPng"]').click();
    await page.waitForSelector('[data-dialog="export-png"]');
    const warn = await ev(() => document.querySelector('[data-dialog="export-png"] [data-field="translucency-warning"]')?.textContent ?? null);
    // 취소 버튼에 초점을 두고 Enter → 취소
    await page.locator('[data-dialog="export-png"] [data-dialog-button="cancel"]').focus();
    const f = await collectDownloads(1, () => page.keyboard.press('Enter'), 800);
    const left = await page.locator('[data-dialog]').count();
    check('B27-3 불투명도 0.5 → 반투명 경고, 취소 버튼 Enter는 취소(내려받기 없음)', warn !== null && /반투명/.test(warn) && f.length === 0 && left === 0, { warn, downloads: f.length, left });
    await run({ type: 'edit.undo' });
  }

  // ── 4. 프로젝트 저장 → 새 문서 → 열기(파일 선택 창) ──
  {
    const before = await S();
    const hashesBefore = await allHashes();
    const saved = await collectDownloads(1, () => page.locator('[data-action="file.save"]').click());
    const afterSave = await S();
    check('B36-2 프로젝트 파일 이름 hero_run_1.pxe.json, 저장 뒤 dirty false', saved.length === 1 && saved[0].name === 'hero_run_1.pxe.json' && afterSave.dirty === false, { files: saved.map((f) => f.name), dirty: afterSave.dirty });
    await run({ type: 'document.new', options: { width: 16, height: 16 } });
    const fcP = page.waitForEvent('filechooser');
    await page.locator('[data-action="file.open"]').click();
    const fc = await fcP;
    await fc.setFiles(saved[0].path);
    await page.waitForFunction(() => window.__pxe.summary().width === 32, null, { timeout: 4000 }).catch(() => {});
    const after = await S();
    const hashesAfter = await allHashes();
    const pick = (s) => ({ name: s.name, w: s.width, h: s.height, layers: s.layers, frames: s.frames, palette: s.palette });
    check('B25-1 저장 → 열기 왕복: 이름·크기·레이어(id·이름·보이기·불투명도)·프레임(id·시간)·팔레트·모든 셀 해시 같음', JSON.stringify(pick(before)) === JSON.stringify(pick(after)) && JSON.stringify(hashesBefore) === JSON.stringify(hashesAfter), { before: pick(before), after: pick(after), hb: hashesBefore, ha: hashesAfter });
    check('B13-1 열기 뒤 dirty false, 실행 취소 기록 비어 있음', after.dirty === false && after.undoDepth === 0, { dirty: after.dirty, undo: after.undoDepth });

    // 높은 버전 파일 → 오류 대화상자, 문서 그대로
    const text = JSON.parse(readFileSync(saved[0].path, 'utf8'));
    text.version = 2;
    const badPath = path.join(dlDir, 'qa-int-v2.pxe.json');
    writeFileSync(badPath, JSON.stringify(text));
    const h0 = await allHashes();
    const fcP2 = page.waitForEvent('filechooser');
    await page.locator('[data-action="file.open"]').click();
    const fc2 = await fcP2;
    await fc2.setFiles(badPath);
    await page.waitForSelector('[data-dialog="message"]', { timeout: 3000 }).catch(() => {});
    const msg = await ev(() => document.querySelector('[data-dialog="message"]')?.textContent ?? null);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    const left = await page.locator('[data-dialog]').count();
    check('B25-2 높은 버전 파일: 오류 대화상자(버전 값 포함), Enter로 닫힘, 문서 그대로', msg !== null && msg.includes('2') && left === 0 && JSON.stringify(h0) === JSON.stringify(await allHashes()), { msg, left });

    // dirty 상태에서 열기 → 확인 대화상자, 취소하면 그대로. 연 문서의 활성 레이어는 맨 위(숨김)라 보이는 레이어로 바꾼 뒤 그린다
    await run({ type: 'layer.select', layerId: after.layers[0].id });
    await ev(() => window.__pxe.stroke('pen', [{ x: 1, y: 1 }]));
    await page.locator('[data-action="file.open"]').click();
    await page.waitForSelector('[data-dialog="confirm"]', { timeout: 2000 }).catch(() => {});
    const confirmShown = await page.locator('[data-dialog="confirm"]').count();
    await page.keyboard.press('Escape');
    check('B13-2 저장 안 된 변경이 있으면 열기 전에 DOM 확인 대화상자, Esc는 취소', confirmShown === 1 && (await page.locator('[data-dialog]').count()) === 0, { confirmShown });
    await run({ type: 'edit.undo' });
  }

  // ── 5. 팔레트 파일: UI로 .hex·.gpl 저장 → 불러오기 ──
  {
    const pal = (await S()).palette;
    const hexF = await collectDownloads(1, () => page.locator('[data-action="palette.export"][data-format="hex"]').click());
    const gplF = await collectDownloads(1, () => page.locator('[data-action="palette.export"][data-format="gpl"]').click());
    const hexText = hexF[0] ? readFileSync(hexF[0].path, 'utf8') : '';
    const gplText = gplF[0] ? readFileSync(gplF[0].path, 'utf8') : '';
    const hookGpl = await ev(() => window.__pxe.savePalette('gpl'));
    check('B36-3 팔레트 파일 이름 hero_run_1.hex·.gpl', hexF[0]?.name === 'hero_run_1.hex' && gplF[0]?.name === 'hero_run_1.gpl', { names: [hexF[0]?.name, gplF[0]?.name] });
    check('B26-0 UI .gpl 내용 = __pxe.savePalette("gpl")', gplText === hookGpl, { ui: gplText.split('\n').slice(0, 2), hook: hookGpl.split('\n').slice(0, 2) });
    // 팔레트를 바꾼 뒤 .gpl을 불러온다
    await run({ type: 'palette.set', colors: [{ r: 1, g: 2, b: 3, a: 255 }] });
    const fcP = page.waitForEvent('filechooser');
    await page.locator('[data-action="palette.import"]').click();
    const fc = await fcP;
    await fc.setFiles(gplF[0].path);
    await page.waitForTimeout(300);
    const after = await S();
    const rgbOnly = pal.map((h) => h.slice(0, 7));
    const dedup = rgbOnly.filter((h, i) => rgbOnly.indexOf(h) === i);
    check('B26-1 .gpl 저장 → 불러오기: 순서·RGB 같음(알파는 버림), 알림에 중복 수', JSON.stringify(after.palette) === JSON.stringify(dedup), { before: pal, after: after.palette, notice: after.notice });
    await page.keyboard.press('Control+KeyZ');
    const undone = await S();
    check('B26-2 팔레트 불러오기는 실행 취소 한 번으로 되돌아감', JSON.stringify(undone.palette) === JSON.stringify(['#010203']), undone.palette);
    // .hex 불러오기(앞 '#' 없는 줄)
    const fcP2 = page.waitForEvent('filechooser');
    await page.locator('[data-action="palette.import"]').click();
    const fc2 = await fcP2;
    await fc2.setFiles(hexF[0].path);
    await page.waitForTimeout(300);
    const afterHex = await S();
    check('B1-2 .hex 줄(# 없음)을 colorApi와 같은 결과로 읽음', JSON.stringify(afterHex.palette) === JSON.stringify(dedup), { hexText: hexText.split('\n').slice(0, 3), palette: afterHex.palette.slice(0, 3) });
  }
  return results;
}
