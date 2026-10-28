// 선택 영역(전체 선택 포함)이 있을 때 외곽선 잘림 경고가 나오는지 관찰한다(core-fill-outline minor 지적의 소비자 쪽 영향).
import { expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';

it('전체 선택 상태에서 가장자리 실루엣에 외곽선을 적용하면 잘림 경고가 나오지 않는다(관찰)', () => {
  const d = documentApi.create({ width: 3, height: 3 });
  bufferApi.set(documentApi.celAt(d, 0, 0), 0, 0, { r: 1, g: 2, b: 3, a: 255 });
  const s = storeApi.create(d);
  actionsApi.apply(s, { type: 'selection.selectAll' });
  actionsApi.apply(s, { type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: { r: 8, g: 8, b: 8, a: 255 } } });
  expect(s.getState().notice?.level).toBe('info');
  expect(s.getState().notice?.text).toBe('외곽선 2화소를 칠했습니다');
});
