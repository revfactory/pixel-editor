// QA 확인용(ui-dialogs 1회차). 실제 Chrome DOM에서 dialogsApi를 열고 수용 기준의 (브라우저) 항목을 확인한다.
// 결과는 #out에 JSON으로 쓴다. 판정 근거로 쓰고 지우지 않는다.
import { documentApi } from '../../../src/core/document';
import type { PixelDocument } from '../../../src/core/types';
import { dialogsApi } from '../../../src/ui/dialog';

type Row = { name: string; ok: boolean; got: unknown };
const rows: Row[] = [];
const check = (name: string, ok: boolean, got: unknown): void => {
  rows.push({ name, ok, got });
};
const q = <T extends Element = HTMLElement>(s: string): T | null => document.querySelector<T>(s);
const qa = (s: string): number => document.querySelectorAll(s).length;
const keydown = (target: EventTarget, key: string, extra: KeyboardEventInit = {}): boolean =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const visible = (el: Element | null): boolean => {
  if (!(el instanceof HTMLElement)) return false;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
};

function sixFrameDoc(topOpacity: number | null): PixelDocument {
  const doc = documentApi.create({ width: 32, height: 32, name: 'hero' });
  for (let i = 2; i <= 6; i++) {
    doc.frames.push({ id: `f${i}`, duration: 100 });
    for (const l of doc.layers) l.cels.set(`f${i}`, { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4) });
  }
  if (topOpacity !== null) {
    const top = documentApi.makeLayer(doc, '그림자');
    top.opacity = topOpacity;
    doc.layers.push(top);
  }
  return doc;
}

async function run(): Promise<void> {
  // 브라우저 기본 대화상자 호출을 기록한다
  const nativeCalls: string[] = [];
  window.alert = () => void nativeCalls.push('alert');
  window.confirm = () => (nativeCalls.push('confirm'), true);
  window.prompt = () => (nativeCalls.push('prompt'), null);

  const windowKeys: string[] = [];
  window.addEventListener('keydown', (e) => windowKeys.push(e.key));

  const d = dialogsApi.create(document.body);
  const opener = q<HTMLButtonElement>('#opener')!;

  // ── 기준 3: confirm 확인·취소·Esc
  check('isOpen 처음 false', d.isOpen() === false, d.isOpen());
  opener.focus();
  let pc = d.confirm('지울까요?', '지우기');
  const box = q('[role=dialog]');
  check('confirm 열림: isOpen true', d.isOpen() === true, d.isOpen());
  check('role=dialog 1개, aria-modal=true', qa('[role=dialog]') === 1 && box?.getAttribute('aria-modal') === 'true', [
    qa('[role=dialog]'),
    box?.getAttribute('aria-modal'),
  ]);
  check('dialog.css 적용(layer position fixed)', getComputedStyle(q('.pxe-dialog-layer')!).position === 'fixed', getComputedStyle(q('.pxe-dialog-layer')!).position);
  check('확인 버튼 문구 okLabel', q('[data-dialog-button=ok]')?.textContent === '지우기', q('[data-dialog-button=ok]')?.textContent);
  q<HTMLButtonElement>('[data-dialog-button=ok]')!.click();
  q<HTMLButtonElement>('[data-dialog-button=ok]')?.click(); // 두 번 눌러도 한 번만(요소가 이미 없으면 무시)
  const vOk = await pc;
  check('confirm 확인 → true', vOk === true, vOk);
  check('확인 뒤 요소 제거·isOpen false', qa('[role=dialog]') === 0 && qa('.pxe-dialog-layer') === 0 && d.isOpen() === false, [
    qa('[role=dialog]'),
    d.isOpen(),
  ]);
  check('닫힌 뒤 연 버튼으로 초점 복귀', document.activeElement === opener, document.activeElement?.id);

  pc = d.confirm('x');
  q<HTMLButtonElement>('[data-dialog-button=cancel]')!.click();
  const vCancel = await pc;
  check('confirm 취소 버튼 → false', vCancel === false, vCancel);
  check('취소 뒤 요소 제거·isOpen false', qa('[role=dialog]') === 0 && d.isOpen() === false, [qa('[role=dialog]'), d.isOpen()]);

  windowKeys.length = 0;
  pc = d.confirm('x');
  keydown(document.activeElement ?? document.body, 'b');
  keydown(document.activeElement ?? document.body, 'Escape');
  const vEsc = await pc;
  check('confirm Esc → false', vEsc === false, vEsc);
  check('Esc 뒤 요소 제거·isOpen false', qa('[role=dialog]') === 0 && d.isOpen() === false, [qa('[role=dialog]'), d.isOpen()]);
  check('대화상자 안 b·Escape가 window keydown에 닿지 않음', windowKeys.length === 0, windowKeys.slice());

  // 초점이 대화상자 밖(body)일 때 Esc
  pc = d.confirm('x');
  (document.activeElement as HTMLElement | null)?.blur();
  windowKeys.length = 0;
  keydown(document.body, 'Escape');
  const vEscBody = await pc;
  check('초점이 body일 때 Esc → false, window에 안 닿음', vEscBody === false && windowKeys.length === 0, [vEscBody, windowKeys.slice()]);

  // Enter(body) → 확인
  pc = d.confirm('x');
  keydown(document.body, 'Enter');
  const vEnter = await pc;
  check('confirm에서 초점 없는 Enter → true', vEnter === true, vEnter);

  // Enter가 확인 버튼(초점)에 있을 때: 합성 이벤트는 기본 동작이 없으므로 열린 채여야 한다(기본 동작에 맡김)
  pc = d.confirm('x');
  keydown(document.activeElement!, 'Enter');
  await tick();
  check('confirm 열릴 때 초점은 확인 버튼', (document.activeElement as HTMLElement | null)?.dataset.dialogButton === 'ok', (document.activeElement as HTMLElement | null)?.dataset.dialogButton);
  const stillOpenAfterButtonEnter = d.isOpen();
  q<HTMLButtonElement>('[data-dialog-button=ok]')!.click();
  await pc;
  check('버튼 초점 Enter(합성)는 틀이 처리하지 않음(기본 동작에 맡김)', stillOpenAfterButtonEnter === true, stillOpenAfterButtonEnter);

  // ── 기준 4: 새 문서
  let pn = d.newDocument({ width: 32, height: 32 });
  check('새 문서 열릴 때 초점은 너비 입력칸', (document.activeElement as HTMLElement | null)?.dataset.field === 'width', (document.activeElement as HTMLElement | null)?.dataset.field);
  check('프리셋 버튼 16·24·32·48·64', [...document.querySelectorAll<HTMLElement>('[data-preset]')].map((b) => b.dataset.preset).join(',') === '16,24,32,48,64', [...document.querySelectorAll<HTMLElement>('[data-preset]')].map((b) => b.dataset.preset));
  q<HTMLButtonElement>('[data-preset="24"]')!.click();
  q<HTMLButtonElement>('[data-dialog-button=ok]')!.click();
  const nd24 = await pn;
  check('24 프리셋 + 확인 → {width:24,height:24}', JSON.stringify(nd24) === JSON.stringify({ width: 24, height: 24 }), nd24);

  pn = d.newDocument({ width: 32, height: 32 });
  const w = q<HTMLInputElement>('[data-field=width]')!;
  w.value = '0';
  w.dispatchEvent(new Event('input', { bubbles: true }));
  const okBtn = q<HTMLButtonElement>('[data-dialog-button=ok]')!;
  check('너비 0 → 확인 버튼 disabled', okBtn.disabled === true, okBtn.disabled);
  check('너비 0 → 오류 문구·aria-invalid', q('[data-field=error]')?.textContent !== '' && w.getAttribute('aria-invalid') === 'true', [q('[data-field=error]')?.textContent, w.getAttribute('aria-invalid')]);
  keydown(w, 'Enter');
  check('너비 0에서 Enter로 닫히지 않음', d.isOpen() === true, d.isOpen());
  windowKeys.length = 0;
  keydown(w, 'b');
  check('입력칸에서 b가 window에 닿지 않음', windowKeys.length === 0, windowKeys.slice());
  // 빈칸
  w.value = '';
  w.dispatchEvent(new Event('input', { bubbles: true }));
  check('너비 빈칸 → disabled', okBtn.disabled === true, okBtn.disabled);
  w.value = '40';
  w.dispatchEvent(new Event('input', { bubbles: true }));
  const nameInput = q<HTMLInputElement>('[data-field=name]')!;
  nameInput.value = ' run ';
  nameInput.dispatchEvent(new Event('input', { bubbles: true }));
  check('너비 40 → enabled', okBtn.disabled === false, okBtn.disabled);
  keydown(w, 'Enter');
  const nd40 = await pn;
  check('입력칸 Enter → 확인(40×32, 이름 trim)', JSON.stringify(nd40) === JSON.stringify({ width: 40, height: 32, name: 'run' }), nd40);

  // Tab 가두기
  pn = d.newDocument({ width: 16, height: 16 });
  const dialogBox = q('[role=dialog]')!;
  const focusables = [...dialogBox.querySelectorAll<HTMLElement>('button, input, select, textarea, summary')].filter((n) => !n.matches(':disabled'));
  focusables[focusables.length - 1].focus();
  keydown(document.activeElement!, 'Tab');
  check('마지막 요소에서 Tab → 첫 요소', document.activeElement === focusables[0], [(document.activeElement as HTMLElement | null)?.textContent, focusables[0].textContent]);
  keydown(document.activeElement!, 'Tab', { shiftKey: true });
  check('첫 요소에서 Shift+Tab → 마지막 요소', document.activeElement === focusables[focusables.length - 1], (document.activeElement as HTMLElement | null)?.textContent);
  q<HTMLButtonElement>('[data-dialog-button=cancel]')!.click();
  check('새 문서 취소 → null', (await pn) === null, null);

  // ── 기준 5: 반투명 경고
  const halfDoc = sixFrameDoc(0.5);
  check('validate 0.5 문서', documentApi.validate(halfDoc).length === 0, documentApi.validate(halfDoc));
  const PHRASE = '레이어 불투명도가 100% 미만이라 반투명 화소가 생깁니다';

  let pp = d.exportPng(halfDoc, { scale: 2, frameIndex: 2 });
  let warn = q('[data-field=translucency-warning]');
  check('PNG 대화상자: 0.5 레이어 경고 보임', visible(warn) && (warn?.textContent ?? '').includes(PHRASE) && warn!.classList.contains('pxe-warning'), [visible(warn), warn?.textContent, warn?.className]);
  check('PNG 결과 크기 64 × 64', q('[data-field=size]')?.textContent === '64 × 64', q('[data-field=size]')?.textContent);
  check('PNG 프레임 기본값 initial.frameIndex(2)', q<HTMLSelectElement>('[data-field=frame]')?.value === '2', q<HTMLSelectElement>('[data-field=frame]')?.value);
  const pngEngines = q<HTMLDetailsElement>('[data-field=engine-settings]')!;
  check('PNG 엔진 표 4문구', ['Point (no filter)', 'Nearest', 'pixelArt: true', 'nearest'].every((s) => (pngEngines.textContent ?? '').includes(s)), pngEngines.textContent);
  pngEngines.open = true;
  check('PNG 엔진 표 펼치면 보임', visible(pngEngines.querySelector('table')), visible(pngEngines.querySelector('table')));
  // 열릴 때 초점(select)에서 Enter
  const pngFocusField = (document.activeElement as HTMLElement | null)?.dataset.field;
  keydown(document.activeElement!, 'Enter');
  await tick();
  const pngOpenAfterEnter = d.isOpen();
  check('[참고] PNG 대화상자 첫 초점과 그 상태의 Enter 뒤 열림 여부', true, { focus: pngFocusField, stillOpen: pngOpenAfterEnter });
  if (pngOpenAfterEnter) q<HTMLButtonElement>('[data-dialog-button=ok]')!.click();
  const pngRes = await pp;
  check('PNG 확인 결과', JSON.stringify(pngRes) === JSON.stringify({ scale: 2, frameIndex: 2 }), pngRes);

  let ps = d.exportSheet(halfDoc, { scale: 2, layout: { kind: 'horizontal' }, padding: 0 });
  warn = q('[data-field=translucency-warning]');
  check('시트 대화상자: 0.5 레이어 경고 보임', visible(warn) && (warn?.textContent ?? '').includes(PHRASE), [visible(warn), warn?.textContent]);
  check('시트 결과 크기 384 × 64', q('[data-field=size]')?.textContent === '384 × 64', q('[data-field=size]')?.textContent);
  const sheetEngines = q<HTMLDetailsElement>('[data-field=engine-settings]')!;
  check('시트 엔진 표 4문구·보임', ['Point (no filter)', 'Nearest', 'pixelArt: true', 'nearest'].every((s) => (sheetEngines.textContent ?? '').includes(s)) && visible(sheetEngines.querySelector('table')), [sheetEngines.open, visible(sheetEngines.querySelector('table'))]);
  const layoutSel = q<HTMLSelectElement>('[data-field=layout]')!;
  layoutSel.value = 'grid';
  layoutSel.dispatchEvent(new Event('change', { bubbles: true }));
  const cols = q<HTMLInputElement>('[data-field=columns]')!;
  cols.value = '4';
  cols.dispatchEvent(new Event('input', { bubbles: true }));
  const scaleSel = q<HTMLSelectElement>('[data-field=scale]')!;
  scaleSel.value = '1';
  scaleSel.dispatchEvent(new Event('change', { bubbles: true }));
  const pad = q<HTMLInputElement>('[data-field=padding]')!;
  pad.value = '1';
  pad.dispatchEvent(new Event('input', { bubbles: true }));
  check('격자 4열·간격 1·배율 1 → 131 × 65', q('[data-field=size]')?.textContent === '131 × 65', q('[data-field=size]')?.textContent);
  cols.value = '100';
  cols.dispatchEvent(new Event('input', { bubbles: true }));
  check('격자 열 수 100(프레임보다 큼) → 크기 계산이 실제 내보내기와 같음(6열 197 × 32)', q('[data-field=size]')?.textContent === '197 × 32', q('[data-field=size]')?.textContent);
  cols.value = '4';
  cols.dispatchEvent(new Event('input', { bubbles: true }));
  q<HTMLButtonElement>('[data-dialog-button=ok]')!.click();
  const sheetRes = await ps;
  check('시트 확인 결과', JSON.stringify(sheetRes) === JSON.stringify({ scale: 1, layout: { kind: 'grid', columns: 4 }, padding: 1 }), sheetRes);

  // 불투명 문서는 경고 없음
  const opaqueDoc = sixFrameDoc(1);
  pp = d.exportPng(opaqueDoc, { scale: 1, frameIndex: 0 });
  check('불투명도 1 → PNG 경고 없음', q('[data-field=translucency-warning]') === null, q('[data-field=translucency-warning]') === null);
  keydown(document.activeElement ?? document.body, 'Escape');
  check('PNG Esc → null', (await pp) === null, null);
  ps = d.exportSheet(opaqueDoc, { scale: 1, layout: { kind: 'horizontal' }, padding: 0 });
  check('불투명도 1 → 시트 경고 없음', q('[data-field=translucency-warning]') === null, null);
  keydown(document.activeElement ?? document.body, 'Escape');
  await ps;

  // 메시지·중첩
  const pm = d.message('저장 실패', 'error');
  check('message: 취소 버튼 없음', qa('[data-dialog-button=cancel]') === 0, qa('[data-dialog-button=cancel]'));
  q<HTMLButtonElement>('[data-dialog-button=ok]')!.click();
  await pm;
  const p1 = d.confirm('first');
  const p2 = d.confirm('second');
  keydown(document.activeElement ?? document.body, 'Escape');
  const v2 = await p2;
  check('중첩: Esc는 위 대화상자만 닫음', v2 === false && d.isOpen() === true && qa('.pxe-dialog-layer') === 1, [v2, d.isOpen(), qa('.pxe-dialog-layer')]);
  q<HTMLButtonElement>('[data-dialog-button=ok]')!.click();
  const v1 = await p1;
  check('중첩: 아래 대화상자 확인 → true, 모두 닫힘', v1 === true && d.isOpen() === false, [v1, d.isOpen()]);

  // 닫힌 뒤 키 리스너가 남아 Esc·Enter를 막지 않는지
  windowKeys.length = 0;
  keydown(document.body, 'Enter');
  keydown(document.body, 'Escape');
  check('모두 닫힌 뒤 Enter·Esc는 window에 닿음(리스너 해제)', windowKeys.join(',') === 'Enter,Escape', windowKeys.slice());

  check('브라우저 기본 대화상자 호출 0회', nativeCalls.length === 0, nativeCalls);
}

run()
  .catch((e: unknown) => check('예외', false, String(e instanceof Error ? e.stack : e)))
  .finally(() => {
    const failed = rows.filter((r) => !r.ok).length;
    document.getElementById('out')!.textContent = JSON.stringify({ total: rows.length, failed, rows }, null, 1);
  });
