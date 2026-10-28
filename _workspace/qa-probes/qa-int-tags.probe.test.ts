// 통합 검증(qa-inspector) 확인용 테스트: 태그가 든 프로젝트 파일을 연 뒤 프레임을 지우면 저장 파일을 다시 열 수 없는지.
// 생산자: core/commands.ts(removeFrame·moveFrame는 doc.tags를 고치지 않는다) / 소비자: io/project.ts parse, core/document.ts validate
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import { exportApi } from '../../src/io/export';
import { projectApi } from '../../src/io/project';

function projectWithTag(): string {
  const doc = documentApi.create({ width: 4, height: 4 });
  const store = storeApi.create(doc);
  actionsApi.apply(store, { type: 'frame.add' });
  actionsApi.apply(store, { type: 'frame.add' });
  const raw = JSON.parse(projectApi.serialize(store.getState().doc)) as { tags: unknown[] };
  raw.tags = [{ name: 'run', from: 0, to: 2, direction: 'forward' }];
  return JSON.stringify(raw);
}

describe('태그가 있는 문서에서 프레임 삭제 → 저장 → 다시 열기', () => {
  it('태그가 든 v1 파일은 열린다', () => {
    const r = projectApi.parse(projectWithTag());
    expect(r.ok).toBe(true);
  });
  it('프레임을 하나 지운 뒤 저장한 파일을 다시 열면 실패한다(관찰)', () => {
    const r = projectApi.parse(projectWithTag());
    if (!r.ok) throw new Error(r.error);
    const store = storeApi.create(r.doc);
    const res = actionsApi.apply(store, { type: 'frame.remove', index: 2 });
    expect(res.ok).toBe(true);
    const doc = store.getState().doc;
    expect(doc.tags).toEqual([{ name: 'run', from: 0, to: 2, direction: 'forward' }]);
    expect(documentApi.validate(doc).length).toBeGreaterThan(0);
    const again = projectApi.parse(projectApi.serialize(doc));
    expect(again.ok).toBe(false);
    if (!again.ok) console.log('다시 열기 오류:', again.error);
    // 시트 JSON frameTags도 없는 프레임(2)을 가리킨다
    const sheet = exportApi.sheet(doc, { scale: 1, layout: { kind: 'horizontal' }, padding: 0 });
    expect(sheet.data.frames.length).toBe(2);
    expect(sheet.data.meta.frameTags[0].to).toBe(2);
  });
});
