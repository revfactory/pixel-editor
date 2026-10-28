// QA 확인용(debug-hook 1회차): 색이 0개인 팔레트 파일을 parse가 어떻게 돌려주는지, 훅이 막는지 본다.
import { expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import { paletteFilesApi } from '../../src/io/palette-files';

it('parse 결과 관찰', () => {
  for (const [t, f] of [['', 'hex'], ['zzzzzz\n', 'hex'], ['GIMP Palette\n', 'gpl'], ['GIMP Palette\nName: x\n#\n', 'gpl'], ['\n\n', 'hex']] as const) {
    console.log(JSON.stringify([t, f]), JSON.stringify(paletteFilesApi.parse(t, f)));
  }
  const store = storeApi.create(documentApi.create({ width: 2, height: 2 }));
  console.log('palette.set []', JSON.stringify(actionsApi.apply(store, { type: 'palette.set', colors: [] })), store.getState().doc.palette.length);
  expect(true).toBe(true);
});
