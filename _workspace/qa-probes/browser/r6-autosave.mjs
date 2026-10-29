// 개정 6 검사(N8): 실시간 탭의 자동 저장 복원 배너와 MCP autosave_resolve, 훅 run({type:'autosave.*'}).
// MCP 세션 _workspace/qa-probes/mcp/r6-autosave.json과 함께 실행한다(순서는 _workspace/qa-probes/mcp/README.md).
// A: 기록 없음(훅·MCP 모두 대화상자 없이 바로 실패). B: 기록 복원. C: 깨진 기록(대화상자 없이 실패, 배너 유지),
// 배너가 떠 있는 동안 MCP가 그린 뒤 버리기(그 작업이 바로 기록된다). D: 사람이 배너 [복원]을 누르면 지금처럼 오류 대화상자.
// 결과의 checks는 _workspace/qa-probes/mcp/r6-check.mjs가 세션 결과와 함께 판정한다.
const KEY = 'pxe.autosave.v1';

export default async function (page, h) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const pxe = (fn, arg) => page.evaluate(fn, arg);
  const notice = (text) => pxe((t) => window.__pxe.run({ type: 'notice.show', level: 'info', text: t }), text);
  const dialogTexts = () =>
    pxe(() => [...document.querySelectorAll('[role="dialog"]')].map((d) => d.textContent.trim().slice(0, 120)));
  const banner = () =>
    pxe(() => {
      const b = document.getElementById('pxe-banner');
      return b === null ? null : { hidden: b.hidden, text: b.textContent.trim().slice(0, 120) };
    });
  const ready = async () => {
    await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
    await page.waitForFunction(
      () => document.getElementById('pxe-mcp-status')?.getAttribute('data-mcp-state') === 'connected',
      null,
      { timeout: 30000 },
    );
  };
  /** 알림 text가 보일 때까지 기다리며 대화상자가 떴는지 기록한다. 대화상자가 남아 있으면 Enter로 닫는다 */
  const waitNotice = async (text, ms) => {
    const seen = [];
    const t0 = Date.now();
    let reached = false;
    while (Date.now() - t0 < ms) {
      const d = await dialogTexts();
      if (d.length > 0) seen.push(...d);
      if ((await pxe(() => window.__pxe.summary().notice)) === text) {
        reached = true;
        break;
      }
      await page.waitForTimeout(200);
    }
    if ((await dialogTexts()).length > 0) await page.keyboard.press('Enter');
    return { reached, dialogs: [...new Set(seen)] };
  };
  const brokenRecord = () =>
    pxe((key) => localStorage.setItem(key, JSON.stringify({ savedAt: new Date().toISOString(), revision: 3, project: '{"broken":true}' })), KEY);

  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await pxe(() => localStorage.clear());
  await page.reload();
  await ready();

  // ── A: 기록 없음 ──
  // 훅 경로: 대화상자 없이 2초 안에 ok=false여야 한다(고치기 전에는 대화상자를 닫을 때까지 끝나지 않으므로 3초에서 끊는다)
  const hookA = await pxe(async () => {
    const t0 = performance.now();
    const r = await Promise.race([
      Promise.resolve(window.__pxe.run({ type: 'autosave.restore' })).then((v) => ({ settled: true, ok: v.ok, message: v.message ?? null })),
      new Promise((res) => setTimeout(() => res({ settled: false, ok: null, message: null }), 3000)),
    ]);
    return { ...r, ms: Math.round(performance.now() - t0), dialogs: document.querySelectorAll('[role="dialog"]').length };
  });
  if ((await dialogTexts()).length > 0) await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await notice('r6-phaseA');
  const a = await waitNotice('r6-A-done', 25000);

  // ── B: 기록 만들기 → 새로 고침 → MCP 복원 ──
  await pxe(() => window.__pxe.run({ type: 'document.new', options: { width: 16, height: 16 } }));
  await pxe(() => window.__pxe.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 3, y: 3 }));
  await page.waitForTimeout(2500);
  const storedB = await pxe((key) => localStorage.getItem(key) !== null, KEY);
  await page.reload();
  await ready();
  const bannerBeforeB = await banner();
  await notice('r6-phaseB');
  const b = await waitNotice('r6-B-done', 40000);
  const bannerAfterB = await banner();
  const restoredB = await pxe(() => ({ px: window.__pxe.getPixel(3, 3), dirty: window.__pxe.summary().dirty }));

  // ── C: 깨진 기록 → MCP 복원 실패(배너 유지) → 배너 중 MCP 그리기 → MCP 버리기 ──
  await brokenRecord();
  await page.reload();
  await ready();
  const bannerBeforeC = await banner();
  await notice('r6-phaseC');
  const c = await waitNotice('r6-C-done', 40000);
  const recordAtC = await pxe((key) => {
    const text = localStorage.getItem(key);
    return { rec: text === null ? null : JSON.parse(text), revision: window.__pxe.summary().revision };
  }, KEY);
  await page.waitForTimeout(1500);
  const recordLaterC = await pxe((key) => localStorage.getItem(key) !== null, KEY);
  const bannerAfterC = await banner();
  const shotC = await h.shot('r6-autosave-c');

  // ── D: 사람 경로(화면 버튼)는 지금처럼 오류 대화상자를 보인다 ──
  await brokenRecord();
  await page.reload();
  await page.waitForFunction(() => window.__pxe !== undefined, null, { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById('pxe-banner')?.hidden === false, null, { timeout: 10000 });
  await page.click('#pxe-banner [data-action="autosave.restore"]');
  let humanDialog = [];
  try {
    await page.waitForSelector('[role="dialog"]', { timeout: 3000 });
    humanDialog = await dialogTexts();
  } catch {
    humanDialog = [];
  }
  const shotD = await h.shot('r6-autosave-d-dialog');
  if (humanDialog.length > 0) await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const bannerAfterHumanError = await banner();
  await page.waitForFunction(() => !document.querySelector('#pxe-banner [data-action="autosave.discard"]')?.disabled, null, { timeout: 5000 }).catch(() => undefined);
  await page.click('#pxe-banner [data-action="autosave.discard"]');
  await page.waitForTimeout(400);
  const bannerAfterHumanDiscard = await banner();

  const checks = {
    hookNoRecordQuiet: hookA.settled === true && hookA.ok === false && hookA.ms < 2000 && hookA.dialogs === 0,
    noDialogA: a.reached && a.dialogs.length === 0,
    storedB,
    bannerShownB: bannerBeforeB !== null && bannerBeforeB.hidden === false,
    bannerHiddenAfterB: b.reached && bannerAfterB !== null && bannerAfterB.hidden === true,
    restoredPixelB: restoredB.px === '#c808f8',
    dirtyAfterB: restoredB.dirty === true,
    noDialogB: b.dialogs.length === 0,
    bannerShownC: bannerBeforeC !== null && bannerBeforeC.hidden === false,
    noDialogC: c.reached && c.dialogs.length === 0,
    bannerHiddenAfterC: bannerAfterC !== null && bannerAfterC.hidden === true,
    discardSavesBannerWork: recordAtC.rec !== null && recordAtC.rec.revision === recordAtC.revision && recordLaterC,
    humanRestoreShowsDialog: humanDialog.some((t) => t.includes('열 수 없')),
    humanBannerKeptAfterError: bannerAfterHumanError !== null && bannerAfterHumanError.hidden === false,
    humanDiscardHides: bannerAfterHumanDiscard !== null && bannerAfterHumanDiscard.hidden === true,
    noPageErrors: errors.length === 0,
  };
  return {
    pass: Object.values(checks).every(Boolean),
    checks,
    detail: { hookA, a, b, c, recordAtC: { revision: recordAtC.revision, recRevision: recordAtC.rec?.revision ?? null }, humanDialog, errors },
    shots: [shotC, shotD],
  };
}
