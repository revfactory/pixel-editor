// 통합 검증: 실행 취소·다시 실행 뒤 패널 DOM이 문서와 같은지(B14), 메뉴 막대 실행 취소 버튼 상태
const results = [];
const check = (id, pass, detail) => results.push({ id, pass: !!pass, detail });

export default async function (page) {
  await page.waitForFunction(() => typeof window.__pxe === 'object');
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const S = () => ev(() => window.__pxe.summary());
  const run = (a) => ev((a) => window.__pxe.run(a), a);
  const dom = () => ev(() => ({
    layers: Array.from(document.querySelectorAll('[data-layer-id]')).map((r) => `${r.getAttribute('data-layer-id')}:${r.querySelector('.pxe-layer-name').textContent}:${r.querySelector('.pxe-layer-visible').checked}`),
    frames: document.querySelectorAll('[data-frame]').length,
    activeFrame: Array.from(document.querySelectorAll('[data-frame]')).findIndex((c) => c.getAttribute('aria-pressed') === 'true'),
    swatches: document.querySelectorAll('[data-index]').length,
    undoDisabled: document.querySelector('[data-action="edit.undo"]').disabled,
    redoDisabled: document.querySelector('[data-action="edit.redo"]').disabled,
    title: document.querySelector('.pxe-menu-doc-name').textContent + document.querySelector('.pxe-menu-dirty').textContent,
    status: Array.from(document.querySelectorAll('.pxe-status-seg')).map((s) => s.textContent).slice(3, 5),
  }));
  const model = async () => {
    const s = await S();
    return {
      layers: s.layers.slice().reverse().map((l) => `${l.id}:${l.name}:${l.visible}`),
      frames: s.frames.length,
      activeFrame: s.activeFrame,
      swatches: s.palette.length,
      undoDisabled: s.undoDepth === 0,
      redoDisabled: s.redoDepth === 0,
      title: s.name + (s.dirty ? '*' : ''),
      status: [s.layers.find((l) => l.id === s.activeLayerId).name, `${s.activeFrame + 1}/${s.frames.length}`],
    };
  };
  const steps = [
    ['layer.add', () => run({ type: 'layer.add' })],
    ['rename', async () => { const s = await S(); return run({ type: 'layer.setProps', props: { name: '외곽선' } }); }],
    ['hide', () => run({ type: 'layer.setProps', props: { visible: false } })],
    ['frame.duplicate', () => run({ type: 'frame.duplicate' })],
    ['frame.add', () => run({ type: 'frame.add' })],
    ['palette.add', () => run({ type: 'palette.add', color: { r: 1, g: 2, b: 3, a: 255 } })],
    ['stroke', async () => { await run({ type: 'layer.setProps', props: { visible: true } }); return ev(() => window.__pxe.stroke('pen', [{ x: 2, y: 2 }])); }],
  ];
  const mism = [];
  const compare = async (label) => {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const d = await dom();
    const m = await model();
    if (JSON.stringify(d) !== JSON.stringify(m)) mism.push({ label, dom: d, model: m });
  };
  await compare('start');
  for (const [label, fn] of steps) { await fn(); await compare(label); }
  const depth = (await S()).undoDepth;
  for (let i = 0; i < depth; i++) { await page.locator('[data-action="edit.undo"]').click(); await compare(`undo ${i + 1}`); }
  for (let i = 0; i < depth; i++) { await page.locator('[data-action="edit.redo"]').click(); await compare(`redo ${i + 1}`); }
  check('D1 각 변경·메뉴 막대 실행 취소·다시 실행 뒤 레이어 행·프레임 칸·활성 프레임·견본 수·실행 취소 버튼 상태·문서 이름*·상태 표시줄이 문서와 같음', mism.length === 0, mism.slice(0, 3));
  return results;
}
