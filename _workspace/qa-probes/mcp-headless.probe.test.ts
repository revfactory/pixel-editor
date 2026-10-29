// QA 확인용(mcp-headless 1회차): 헤드리스 대상의 도구 문맥·디스패처·히스토리 연결을 수용 기준 밖 경로로 확인한다.
import { describe, expect, it } from 'vitest';
import { headlessTargetApi } from '../../src/mcp/headless';
import { BRIDGE_METHODS } from '../../src/debug/types';
import type { PxeDebugApi } from '../../src/debug/types';

describe('mcp-headless QA 확인', () => {
  it('Q1 스포이트 획이 도구 문맥 dispatch로 주 색을 바꾼다', async () => {
    const t = headlessTargetApi.create();
    expect((await t.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 2, y: 2 })).ok).toBe(true);
    expect((await t.stroke('eyedropper', [{ x: 2, y: 2 }])).ok).toBe(true);
    expect((await t.summary()).primary).toBe('#c808f8');
    // 오른쪽 버튼은 보조 색
    expect((await t.drawPixelMap({ rows: ['K'], legend: { K: '#08f8f8' }, x: 4, y: 4 })).ok).toBe(true);
    await t.stroke('eyedropper', [{ x: 4, y: 4 }], { button: 2 });
    expect((await t.summary()).secondary).toBe('#08f8f8');
  });

  it('Q2 사각 선택 획이 dispatch로 선택 영역을 만든다', async () => {
    const t = headlessTargetApi.create();
    await t.stroke('select', [
      { x: 1, y: 2 },
      { x: 4, y: 6 },
    ]);
    expect((await t.summary()).selection).toEqual({ x: 1, y: 2, w: 4, h: 5 });
  });

  it('Q3 loadProject(document.replace, 새 히스토리) 뒤 획과 실행 취소가 새 히스토리에서 동작한다', async () => {
    const src = headlessTargetApi.create();
    await src.run({ type: 'document.new', options: { width: 8, height: 6 } });
    await src.drawPixelMap({ rows: ['KK'], legend: { K: '#c808f8' }, x: 0, y: 0 });
    const text = await src.saveProject();

    const t = headlessTargetApi.create();
    await t.stroke('pen', [{ x: 0, y: 0 }]); // 옛 히스토리에 한 단계
    expect((await t.loadProject(text)).ok).toBe(true);
    const s = await t.summary();
    expect([s.width, s.height, s.undoDepth]).toEqual([8, 6, 0]);
    const loaded = await t.celHash();
    expect((await t.stroke('fill', [{ x: 5, y: 5 }])).ok).toBe(true);
    expect((await t.summary()).undoDepth).toBe(1);
    expect(await t.colorCounts()).toEqual({ '#c808f8': 2, '#080808': 46 });
    await t.run({ type: 'edit.undo' });
    expect(await t.celHash()).toBe(loaded);
    expect((await t.summary()).undoDepth).toBe(0);
  });

  it('Q4 대각선 펜 획의 알파는 0 또는 255뿐이다(안티앨리어싱 없음)', async () => {
    const t = headlessTargetApi.create();
    await t.stroke('pen', [
      { x: 0, y: 0 },
      { x: 31, y: 20 },
    ]);
    const stats = await t.alphaStats();
    expect(stats.partial).toBe(0);
    expect(stats.opaque).toBe(32);
    expect(stats.transparent + stats.opaque).toBe(32 * 32);
  });

  it('Q5 previewFrame이 활성 프레임을 따른다', async () => {
    const t = headlessTargetApi.create();
    expect((await t.run({ type: 'frame.add' })).ok).toBe(true);
    const s = await t.summary();
    expect(s.frames).toHaveLength(2);
    expect(s.preview.frame).toBe(s.activeFrame);
    await t.run({ type: 'frame.select', index: 0 });
    const s2 = await t.summary();
    expect(s2.activeFrame).toBe(0);
    expect(s2.preview.frame).toBe(0);
  });

  it('Q6 대상 객체는 고정되어 있고 메서드 키가 BRIDGE_METHODS와 정확히 같다', () => {
    const t = headlessTargetApi.create();
    expect(Object.isFrozen(t)).toBe(true);
    const own = Object.keys(t).filter((k) => k !== 'kind' && k !== 'label').sort();
    expect(own).toEqual(Object.keys(BRIDGE_METHODS).sort());
    // pixelToClient·version은 대상에 없다
    expect(Reflect.has(t, 'pixelToClient')).toBe(false);
    expect(Reflect.has(t, 'version')).toBe(false);
  });

  it('Q7 toTarget은 호출 시점에 훅을 동기로 부르지 않는다(다음 마이크로태스크)', async () => {
    const calls: string[] = [];
    const engine = headlessTargetApi.createEngine();
    const spy: PxeDebugApi = { ...engine.api, summary: (...a) => { calls.push('summary'); return engine.api.summary(...a); } };
    const t = headlessTargetApi.toTarget(spy, 'headless', 'x');
    const p = t.summary();
    expect(calls).toEqual([]);
    await p;
    expect(calls).toEqual(['summary']);
  });

  it('Q8 획 도중 실시간 화소 알림(invalidate → notifyLivePixels)이 저장소 구독자에게 간다', async () => {
    const engine = headlessTargetApi.createEngine();
    let live = 0;
    engine.store.subscribe((c) => {
      if (c.live) live += 1;
    });
    const t = headlessTargetApi.toTarget(engine.api, 'headless', '헤드리스');
    await t.stroke('pen', [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
    ]);
    expect(live).toBeGreaterThan(0);
  });

  it('Q9 헤드리스 디스패처의 자동 저장 문구는 명세 문구와 글자 하나까지 같다', async () => {
    const t = headlessTargetApi.create();
    const r = await t.run({ type: 'autosave.restore' });
    expect(r).toEqual({
      ok: false,
      message:
        '자동 저장·파일 대화상자 액션은 실시간 대상(npm run dev로 연 브라우저 탭)에서만 쓸 수 있습니다. 헤드리스 대상에는 자동 저장 기록이 없습니다.',
    });
  });
});
