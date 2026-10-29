// 항목 검증(fix-mcp-tool-kit, 개정 6) 확인용: 실제 헤드리스 대상(훅 summary의 noticeSeq)으로 changeInfo의 notice 판정을 본다.
// 가짜 요약이 아니라 훅이 만든 요약으로, 앞 호출의 알림이 남은 상태와 같은 문구가 다시 뜬 상태를 구분하는지 확인한다.
import { describe, expect, it } from 'vitest';
import { headlessTargetApi } from '../../src/mcp/headless';
import { toolKit } from '../../src/mcp/tool-kit';
import type { TargetAcquired } from '../../src/mcp/types';

describe('changeInfo + 실제 헤드리스 대상', () => {
  it('앞에서 띄운 알림이 남아 있으면 그리기 결과의 notice는 null이고, 같은 문구라도 새로 띄우면 notice에 실린다', async () => {
    const t = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'headless', '헤드리스');
    // 앞 호출의 알림
    const shown = await t.run({ type: 'notice.show', level: 'info', text: '앞 호출 알림' });
    expect(shown.ok).toBe(true);
    const before1 = await t.summary();
    expect(before1.notice).toBe('앞 호출 알림');
    expect(typeof before1.noticeSeq).toBe('number');

    // 알림을 띄우지 않는 그리기
    const r1 = await t.drawPixelMap({ rows: ['K'], legend: { K: '#08f8f8' }, x: 1, y: 1 });
    expect(r1.ok).toBe(true);
    const info1 = await toolKit.changeInfo(t, before1);
    expect(info1.changed).toBe(true);
    expect(info1.notice).toBeNull();

    // 같은 문구를 다시 띄우면 번호가 바뀌므로 이번 호출의 알림이다
    const before2 = await t.summary();
    await t.run({ type: 'notice.show', level: 'info', text: '앞 호출 알림' });
    const info2 = await toolKit.changeInfo(t, before2);
    expect(info2.notice).toBe('앞 호출 알림');
    expect(info2.changed).toBe(false);

    // 알림을 지우면(번호 → null) notice는 null
    const before3 = await t.summary();
    await t.run({ type: 'notice.clear' });
    const info3 = await toolKit.changeInfo(t, before3);
    expect(info3.notice).toBeNull();

    // 지운 뒤 새 알림: 번호가 지우기 전 번호로 되돌아가지 않아 새 알림으로 잡힌다
    const before4 = await t.summary();
    expect(before4.noticeSeq).toBeNull();
    await t.run({ type: 'notice.show', level: 'info', text: '새 알림' });
    const after4 = await t.summary();
    expect(after4.noticeSeq).not.toBe(before2.noticeSeq);
    const info4 = await toolKit.changeInfo(t, before4);
    expect(info4.notice).toBe('새 알림');
  });

  it('afterAcquire: 실제 대상에서 expectOk가 던진 오류도 targetSwitched와 함께 실패 결과가 된다', async () => {
    const t = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'headless', '헤드리스');
    const acq: TargetAcquired = { target: t, switched: '탭 연결이 끊겨 headless로 돌아왔다' };
    const r = await toolKit.afterAcquire(acq, async () => {
      const res = await acq.target.run({ type: 'selection.delete' });
      toolKit.expectOk({ ok: false, message: res.message ?? '선택 영역이 없다' }, '선택 삭제');
      return toolKit.ok(acq);
    });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toMatchObject({ ok: false, targetSwitched: '탭 연결이 끊겨 headless로 돌아왔다' });
    const first = r.content[0];
    expect(first.type).toBe('text');
    if (first.type === 'text') {
      expect(first.text.split('\n')[0]).toBe('대상이 바뀌었다: 탭 연결이 끊겨 headless로 돌아왔다');
      expect(first.text.split('\n')[1].startsWith('이번 호출은 실패했다: 선택 삭제: ')).toBe(true);
    }
  });
});
