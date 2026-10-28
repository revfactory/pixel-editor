// 통합 검증(qa-inspector) 브라우저 시나리오 3: 자동 저장(B29)·복원 배너·dirty 표시(B14)·확인 대화상자(B13).
const results = [];
const check = (id, pass, detail) => results.push({ id, pass: !!pass, detail });
const KEY = 'pxe.autosave.v1';

export default async function (page) {
  const ready = () => page.waitForFunction(() => typeof window.__pxe === 'object');
  await ready();
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const S = () => ev(() => window.__pxe.summary());
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const rec = () => ev((k) => localStorage.getItem(k), KEY);
  const center = (x, y) => ev(([x, y]) => window.__pxe.pixelToClient(x, y), [x, y]);
  const clickPx = async (x, y) => { const c = await center(x, y); await page.mouse.click(c.x, c.y); await page.mouse.move(3, 3); };
  const banner = () => ev(() => { const b = document.getElementById('pxe-banner'); return { hidden: b.hidden, text: b.textContent }; });
  const dirtyMark = () => ev(() => document.querySelector('.pxe-menu-dirty')?.textContent ?? null);
  const pixelInRecord = async (x, y) => ev(([x, y, k]) => {
    const r = JSON.parse(localStorage.getItem(k));
    const p = JSON.parse(r.project);
    return { revision: r.revision, cels: p.cels.length };
  }, [x, y, KEY]);

  // 1. 기록 없음 → 배너 없음, 그리면 1초 뒤 기록
  check('C1 기록이 없으면 배너 없음', (await banner()).hidden === true && (await rec()) === null, await banner());
  await clickPx(4, 4);
  const early = await rec();
  await page.waitForTimeout(1300);
  const r1 = await rec();
  check('C2 그리면 1초 뒤 기록이 생김(직후에는 없음)', early === null && r1 !== null, { early: early !== null, later: r1 !== null });

  // 2. 획 도중에는 쓰지 않는다: 변경 A 직후 획 B를 1.5초 동안 누르고 있음
  {
    await clickPx(6, 6); // 변경 A
    const a = await center(10, 10);
    const b = await center(18, 12);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 5 });
    const during0 = await rec();
    await page.waitForTimeout(1500);
    const during = await rec();
    await page.mouse.up();
    await page.mouse.move(3, 3);
    await page.waitForTimeout(1300);
    const after = await rec();
    const revAfter = JSON.parse(after).revision;
    const s = await S();
    check('C3 획을 누르고 있는 동안 기록을 쓰지 않고, 뗀 뒤 1초에 씀', during === during0 && after !== during && revAfter === s.revision, { sameDuring: during === during0, revAfter, rev: s.revision });
  }
  const docBefore = await ev(() => window.__pxe.celHash());

  // 3. 새로 고침 → 배너, 배너 중 그리기는 기록을 덮지 않음
  const recBeforeReload = await rec();
  await page.reload();
  await ready();
  const b1 = await banner();
  const modal = await page.locator('[aria-modal="true"]').count();
  check('C4 기록이 있으면 모달이 아닌 배너, 문구에 자동 저장 멈춤 안내', b1.hidden === false && b1.text.includes('복원하거나 버리기 전에는 자동 저장하지 않습니다') && modal === 0, { b1, modal });
  await clickPx(20, 20);
  await page.waitForTimeout(2000);
  check('C5 배너 중 그리고 2초 뒤에도 기록 그대로', (await rec()) === recBeforeReload, null);

  // 4. [복원] → 문서 복원, 배너 사라짐, '*'
  await page.locator('#pxe-banner [data-action="autosave.restore"]').click();
  await page.waitForTimeout(200);
  const sR = await S();
  check('C6 [복원] → 저장된 문서, 배너 숨김, 메뉴 막대 *', (await ev(() => window.__pxe.celHash())) === docBefore && (await banner()).hidden && (await dirtyMark()) === '*' && sR.dirty === true && sR.undoDepth === 0, { dirtyMark: await dirtyMark(), dirty: sR.dirty, undo: sR.undoDepth });

  // 5. 복원 뒤 새 문서 → 확인 대화상자
  await page.locator('[data-action="file.new"]').click();
  await page.waitForSelector('[data-dialog="confirm"]', { timeout: 2000 }).catch(() => {});
  const confirmNew = await page.locator('[data-dialog="confirm"]').count();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  check('C7 복원 문서에서 새 문서 → DOM 확인 대화상자, Esc 취소 후 문서 그대로', confirmNew === 1 && (await page.locator('[data-dialog]').count()) === 0 && (await ev(() => window.__pxe.celHash())) === docBefore, { confirmNew });
  // 열기도 같은지
  await page.locator('[data-action="file.open"]').click();
  await page.waitForSelector('[data-dialog="confirm"]', { timeout: 2000 }).catch(() => {});
  const confirmOpen = await page.locator('[data-dialog="confirm"]').count();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  check('C8 복원 문서에서 열기 → DOM 확인 대화상자', confirmOpen === 1, { confirmOpen });

  // 6. 복원 뒤 그리면 1초 뒤 기록이 새로 써짐
  const savedAtBefore = JSON.parse(await rec()).savedAt;
  await clickPx(22, 22);
  await page.waitForTimeout(1300);
  const savedAtAfter = JSON.parse(await rec()).savedAt;
  check('C9 복원 뒤 그리면 1초 뒤 기록 갱신(savedAt)', savedAtAfter !== savedAtBefore, { savedAtBefore, savedAtAfter });

  // 7. 1초 안에 새로 고침해도 마지막 변경을 잃지 않음(pagehide flush)
  await clickPx(25, 3);
  await page.reload();
  await ready();
  await page.locator('#pxe-banner [data-action="autosave.restore"]').click();
  await page.waitForTimeout(200);
  const kept = await ev(() => window.__pxe.getPixel(25, 3));
  check('C10 변경 직후(1초 전) 새로 고침해도 복원하면 마지막 획이 있음', kept !== '#00000000' && kept !== null, kept);

  // 8. [버리기] → 기록 지워짐, 이후 그리면 새 기록
  await page.reload();
  await ready();
  await page.locator('#pxe-banner [data-action="autosave.discard"]').click();
  await page.waitForTimeout(100);
  const afterDiscard = await rec();
  await clickPx(2, 2);
  await page.waitForTimeout(1300);
  check('C11 [버리기] → 기록 삭제, 배너 숨김, 그리면 1초 뒤 새 기록', afterDiscard === null && (await banner()).hidden && (await rec()) !== null, { afterDiscard });

  // 9. 저장 안 된 변경에서 열기 → 확인(보이는 레이어에서 그린 뒤)
  {
    await run({ type: 'document.new', options: { width: 32, height: 32 } });
    const s0 = await S();
    await clickPx(9, 9);
    const s1 = await S();
    await page.locator('[data-action="file.open"]').click();
    await page.waitForSelector('[data-dialog="confirm"]', { timeout: 2000 }).catch(() => {});
    const shown = await page.locator('[data-dialog="confirm"]').count();
    await page.keyboard.press('Escape');
    check('C12 그린 뒤 열기 → 확인 대화상자(새 문서 직후 dirty false → 그리면 true)', s0.dirty === false && s1.dirty === true && shown === 1, { d0: s0.dirty, d1: s1.dirty, shown });
  }
  return results;
}
