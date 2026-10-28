// 구독자가 예외를 던질 때 액션 결과와 문서·상태가 어긋나는지 관찰한다.
import { expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';

it('layer.add 중 구독자가 예외를 던지면 레이어는 추가·기록되지만 ok false이고 새 레이어가 활성이 아니다(관찰)', () => {
  const s = storeApi.create(documentApi.create({ width: 2, height: 2 }));
  let throwOnce = true;
  s.subscribe(() => {
    if (throwOnce) {
      throwOnce = false;
      throw new Error('패널 오류');
    }
  });
  const r = actionsApi.apply(s, { type: 'layer.add' });
  expect(r.ok).toBe(false);
  expect(s.getState().doc.layers.length).toBe(2);
  expect(s.history.undoDepth()).toBe(1);
  expect(s.getState().activeLayerId).toBe('l1');
});
