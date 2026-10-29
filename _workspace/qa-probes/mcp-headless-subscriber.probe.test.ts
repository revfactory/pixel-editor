// QA 확인용(mcp-headless 1회차): 저장소 구독자가 던질 때 헤드리스 대상과 브라우저 디스패처의 결과 모양 비교
import { describe, expect, it } from 'vitest';
import { headlessTargetApi } from '../../src/mcp/headless';

describe('mcp-headless 구독자 예외', () => {
  it('S1 loadProject 중 구독자가 던지면 헤드리스 대상은 어떻게 전달하는가', async () => {
    const engine = headlessTargetApi.createEngine();
    const text = engine.api.saveProject();
    engine.store.subscribe(() => {
      throw new Error('구독자 실패');
    });
    const t = headlessTargetApi.toTarget(engine.api, 'headless', '헤드리스');
    let outcome = '';
    try {
      const r = await t.loadProject(text);
      outcome = `resolved ${JSON.stringify(r)}`;
    } catch (err) {
      outcome = `rejected ${err instanceof Error ? err.message : String(err)}`;
    }
    console.error('S1', outcome);
    expect(outcome.length).toBeGreaterThan(0);
  });
});
