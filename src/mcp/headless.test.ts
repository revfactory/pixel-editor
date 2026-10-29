// mcp-headless 수용 기준 검사. create()로 만든 실제 헤드리스 대상을 부르고, 기대값은 결과를 직접 적는다.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BRIDGE_METHODS } from '../debug/types';
import type { BridgeMethod } from '../debug/types';
import { headlessTargetApi } from './headless';

const HERE = path.dirname(fileURLToPath(new URL(import.meta.url)));
const ROOT = path.resolve(HERE, '../..');
const SOURCE_PATH = path.join(HERE, 'headless.ts');

/** 메서드마다 정상 인자로 한 번 부르는 함수. Record라서 BridgeMethod가 늘면 이 표를 채워야 한다 */
function callsFor(t: ReturnType<typeof headlessTargetApi.create>): Record<BridgeMethod, () => Promise<unknown>> {
  return {
    summary: () => t.summary(),
    getPixel: () => t.getPixel(0, 0),
    getCompositePixel: () => t.getCompositePixel(0, 0),
    celHash: () => t.celHash(),
    celCopy: () => t.celCopy(),
    alphaStats: () => t.alphaStats(),
    colorCounts: () => t.colorCounts(),
    run: () => t.run({ type: 'notice.clear' }),
    stroke: () => t.stroke('pen', [{ x: 0, y: 0 }]),
    exportPng: () => t.exportPng(),
    exportSheet: () => t.exportSheet(),
    savePalette: () => t.savePalette('hex'),
    loadPalette: () => t.loadPalette('080808\nf8f8f8\n', 'hex'),
    saveProject: () => t.saveProject(),
    loadProject: () => t.loadProject('{}'),
    drawPixelMap: () => t.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } }),
    readPixelMap: () => t.readPixelMap({ width: 2, height: 2 }),
    previewImage: () => t.previewImage({ maxSize: 64 }),
  };
}

describe('mcp-headless: 대상 모양', () => {
  it("create()의 kind가 'headless', label이 '헤드리스'이고, BRIDGE_METHODS의 키 18개가 모두 함수이며 각각 Promise를 돌려준다", async () => {
    const t = headlessTargetApi.create();
    expect(t.kind).toBe('headless');
    expect(t.label).toBe('헤드리스');

    const keys = Object.keys(BRIDGE_METHODS);
    expect(keys).toHaveLength(18);
    for (const key of keys) expect(typeof Reflect.get(t, key)).toBe('function');

    const calls = callsFor(t);
    expect(Object.keys(calls).sort()).toEqual([...keys].sort());
    for (const key of keys) {
      const fn: unknown = Reflect.get(calls, key);
      if (typeof fn !== 'function') throw new Error(`${key} 호출 함수가 없습니다`);
      const p: unknown = fn();
      expect(p, key).toBeInstanceOf(Promise);
      // 이 표의 인자는 모두 정상 값이라 거부되면 안 된다
      await expect(p, key).resolves.toBeDefined();
    }
  });

  it('훅이 던진 Error는 동기 예외가 아니라 거부된 Promise로 전달된다(경계 B39)', async () => {
    const t = headlessTargetApi.create();
    let p: Promise<unknown> | null = null;
    // 훅의 celHash는 없는 레이어에서 동기로 던진다. 동기 예외가 새어 나오면 이 줄에서 던져 p가 null로 남는다
    expect(() => {
      p = t.celHash({ layer: 5 });
    }).not.toThrow();
    expect(p).toBeInstanceOf(Promise);
    await expect(p).rejects.toThrow('레이어 인덱스 5는 0~0 범위를 벗어납니다.');
  });

  it("toTarget(api, 'live', 주소)는 받은 kind·label을 쓰고 같은 훅을 부른다", async () => {
    const engine = headlessTargetApi.createEngine();
    const t = headlessTargetApi.toTarget(engine.api, 'live', 'http://localhost:5173/');
    expect(t.kind).toBe('live');
    expect(t.label).toBe('http://localhost:5173/');
    const r = await t.drawPixelMap({ rows: ['K'], legend: { K: '#08f8f8' }, x: 0, y: 0 });
    expect(r).toEqual({ ok: true, changed: 1 });
    // 대상이 감싼 훅과 엔진의 훅이 같은 저장소를 본다
    expect(engine.api.getPixel(0, 0)).toBe('#08f8f8');
    expect(engine.store.getState().revision).toBe(1);
  });
});

describe('mcp-headless: 새 문서와 그리기', () => {
  it("await t.summary()의 width·height가 32이고 layers 길이가 1이다. await t.stroke('pen', [{x: 1, y: 1}, {x: 5, y: 1}])이 ok이고 await t.colorCounts()가 {'#080808': 5}다", async () => {
    const t = headlessTargetApi.create();
    const s = await t.summary();
    expect(s.width).toBe(32);
    expect(s.height).toBe(32);
    expect(s.layers).toHaveLength(1);
    expect(s.frames).toHaveLength(1);

    const r = await t.stroke('pen', [
      { x: 1, y: 1 },
      { x: 5, y: 1 },
    ]);
    expect(r.ok).toBe(true);
    expect(await t.colorCounts()).toEqual({ '#080808': 5 });

    // 칠한 위치를 격자로 확인한다. 팔레트 0번 색(#080808)은 문자 'A'다
    const map = await t.readPixelMap({ x: 0, y: 0, width: 7, height: 3 });
    expect(map.rows).toEqual([
      '.......',
      '.AAAAA.',
      '.......',
    ]);
    expect(map.legend).toEqual({ '.': '#00000000', A: '#080808' });
  });

  it('획 → 실행 취소 → 셀 해시가 획 전과 같다(획 하나가 실행 취소 한 단계)', async () => {
    const t = headlessTargetApi.create();
    const before = await t.celHash();
    await t.stroke('pen', [
      { x: 0, y: 0 },
      { x: 3, y: 3 },
    ]);
    expect(await t.celHash()).not.toBe(before);
    expect((await t.summary()).undoDepth).toBe(1);
    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    expect(await t.celHash()).toBe(before);
    expect(await t.colorCounts()).toEqual({});
  });

  it('새 문서로 히스토리가 바뀐 뒤에도 도구 획이 새 히스토리에 쌓이고 실행 취소된다(도구 문맥이 히스토리를 매번 읽는다)', async () => {
    const t = headlessTargetApi.create();
    const created = await t.run({ type: 'document.new', options: { width: 4, height: 3 } });
    expect(created.ok).toBe(true);
    const s = await t.summary();
    expect([s.width, s.height]).toEqual([4, 3]);
    const empty = await t.celHash();

    // 1×1이 아닌 작은 문서의 경계: 오른쪽 아래 끝 화소까지 칠한다
    expect((await t.stroke('pen', [{ x: 3, y: 2 }])).ok).toBe(true);
    expect((await t.readPixelMap()).rows).toEqual([
      '....',
      '....',
      '...A',
    ]);
    expect((await t.summary()).undoDepth).toBe(1);
    expect((await t.run({ type: 'edit.undo' })).ok).toBe(true);
    expect(await t.celHash()).toBe(empty);
  });

  it("await t.drawPixelMap({rows: ['K'], legend: {K: '#c808f8'}, x: 3, y: 3})이 {ok: true, changed: 1}이고 await t.getPixel(3, 3)이 '#c808f8'이다. await t.readPixelMap({x: 99})는 거부되고 문구에 '32×32'가 있다", async () => {
    const t = headlessTargetApi.create();
    const r = await t.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 3, y: 3 });
    expect(r).toEqual({ ok: true, changed: 1 });
    expect(await t.getPixel(3, 3)).toBe('#c808f8');
    expect(await t.getPixel(2, 3)).toBe('#00000000');
    expect(await t.getPixel(4, 3)).toBe('#00000000');

    const rejected = t.readPixelMap({ x: 99 });
    expect(rejected).toBeInstanceOf(Promise);
    await expect(rejected).rejects.toThrow('32×32');
  });

  it('ok=false인 훅 결과는 거부가 아니라 이행 값으로 그대로 전달된다', async () => {
    const t = headlessTargetApi.create();
    // 범위 밖 격자는 훅이 ok=false로 알린다(Error가 아님)
    const r = await t.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 32, y: 0 });
    expect(r.ok).toBe(false);
    expect(r.changed).toBe(0);
    expect(r.message).toContain('x 0~31');
    const empty = await t.stroke('pen', []);
    expect(empty).toEqual({ ok: false, message: '획의 점이 없습니다.' });
  });
});

describe('mcp-headless: 파일 액션 디스패처', () => {
  it("await t.run({type: 'autosave.restore'})와 run({type: 'autosave.discard'})는 ok false이고 문구에 '실시간 대상'이 있다. run({type: 'file.save'})는 ok false다(훅의 차단 목록)", async () => {
    const t = headlessTargetApi.create();
    const before = await t.summary();

    const restore = await t.run({ type: 'autosave.restore' });
    expect(restore.ok).toBe(false);
    expect(restore.message).toContain('실시간 대상');
    expect(restore.message).toContain('npm run dev');

    const discard = await t.run({ type: 'autosave.discard' });
    expect(discard.ok).toBe(false);
    expect(discard.message).toContain('실시간 대상');

    const save = await t.run({ type: 'file.save' });
    expect(save.ok).toBe(false);
    // 차단 목록 문구는 훅이 만든다(대신 쓸 함수 이름을 알린다)
    expect(save.message).toContain('saveProject()');

    // 막힌 액션은 문서·상태를 바꾸지 않는다
    const after = await t.summary();
    expect(after.revision).toBe(before.revision);
    expect(after.dirty).toBe(false);
  });

  it('palette.export·file.open처럼 차단 목록과 FILE_ACTION_TYPES에 함께 있는 액션도 ok false다', async () => {
    const t = headlessTargetApi.create();
    expect((await t.run({ type: 'palette.export', format: 'hex' })).ok).toBe(false);
    expect((await t.run({ type: 'file.open' })).ok).toBe(false);
    expect((await t.run({ type: 'file.new' })).ok).toBe(false);
  });
});

describe('mcp-headless: 엔진 독립성', () => {
  it('createEngine()을 두 번 불러 만든 두 엔진 가운데 하나에 칠해도 다른 엔진의 celHash가 바뀌지 않는다. createEngine().store.getState().doc.width가 32다', () => {
    const a = headlessTargetApi.createEngine();
    const b = headlessTargetApi.createEngine();
    expect(a.store).not.toBe(b.store);
    expect(a.api).not.toBe(b.api);

    const hashA = a.api.celHash();
    const hashB = b.api.celHash();
    // 두 엔진 모두 빈 32×32 문서라 처음 해시는 같다
    expect(hashA).toBe(hashB);

    expect(a.api.stroke('pen', [{ x: 10, y: 10 }]).ok).toBe(true);
    expect(a.api.getPixel(10, 10)).toBe('#080808');
    expect(a.api.celHash()).not.toBe(hashA);
    expect(b.api.celHash()).toBe(hashB);
    expect(b.api.getPixel(10, 10)).toBe('#00000000');
    expect(b.store.getState().revision).toBe(0);

    expect(headlessTargetApi.createEngine().store.getState().doc.width).toBe(32);
    expect(headlessTargetApi.createEngine().store.getState().doc.height).toBe(32);
  });

  it('도구 상태도 엔진마다 따로다: 한 엔진의 상태 변경(주 색)이 다른 엔진에 보이지 않는다', async () => {
    const t1 = headlessTargetApi.create();
    const t2 = headlessTargetApi.create();
    expect((await t1.run({ type: 'color.setPrimary', color: { r: 0xc8, g: 0x08, b: 0xf8, a: 255 } })).ok).toBe(true);
    expect((await t1.summary()).primary).toBe('#c808f8');
    expect((await t2.summary()).primary).toBe('#080808');
    await t1.stroke('pen', [{ x: 0, y: 0 }]);
    await t2.stroke('pen', [{ x: 0, y: 0 }]);
    expect(await t1.getPixel(0, 0)).toBe('#c808f8');
    expect(await t2.getPixel(0, 0)).toBe('#080808');
  });
});

describe('mcp-headless: Node 로드와 import 규칙', () => {
  it(
    "프로젝트 루트에서 TSX_DISABLE_CACHE=1 node --import tsx -e \"import('./src/mcp/headless.ts').then(m => m.headlessTargetApi.create().summary()).then(s => console.error('W', s.width))\"가 종료 코드 0으로 끝나고 stderr에 'W 32'를 쓴다(Vite 없이 Node에서 불러와진다)",
    () => {
      const code =
        "import('./src/mcp/headless.ts').then(m => m.headlessTargetApi.create().summary()).then(s => console.error('W', s.width))";
      const r = spawnSync(process.execPath, ['--import', 'tsx', '-e', code], {
        cwd: ROOT,
        env: { ...process.env, TSX_DISABLE_CACHE: '1' },
        encoding: 'utf8',
        timeout: 20000,
      });
      expect(r.error).toBeUndefined();
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toContain('W 32');
      // 표준 출력은 MCP 프로토콜 전용이므로 불러오는 동안 아무것도 쓰지 않아야 한다
      expect(r.stdout).toBe('');
    },
    20000,
  );

  it('src/mcp/headless.ts에 main, /ui/, renderer, browser-files를 가리키는 import와 import.meta, console.log·console.info·console.debug가 없다(파일 검색)', () => {
    const source = readFileSync(SOURCE_PATH, 'utf8');
    const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2]);
    // 검색식이 실제 import를 찾는지 먼저 확인한다(빈 목록이면 아래 검사가 의미 없다)
    expect(specifiers).toContain('../debug/hook');
    for (const spec of specifiers) {
      expect(spec, spec).not.toMatch(/(^|\/)main(\.ts)?$/);
      expect(spec, spec).not.toContain('/ui/');
      expect(spec, spec).not.toContain('renderer');
      expect(spec, spec).not.toContain('browser-files');
    }
    expect(source).not.toContain('import.meta');
    expect(source).not.toMatch(/console\.(log|info|debug)/);
  });
});
