import { describe, expect, it } from 'vitest';
import { bufferApi } from '../core/buffer';
import { colorApi } from '../core/color';
import { documentApi } from '../core/document';
import type { Frame, PixelBuffer, PixelDocument, RGBA } from '../core/types';
import { base64Api } from './base64';
import { pngApi } from './png';
import { projectApi } from './project';
import type { ProjectParseResult } from './types';

// ─────────────────────────────────────────────────────────────
// 시험 자료 도우미. 기대값은 손으로 적고, 구현과 같은 계산으로 만들지 않는다.
// ─────────────────────────────────────────────────────────────

type Legend = Readonly<Record<string, RGBA>>;

const LEGEND: Legend = {
  t: { r: 0, g: 0, b: 0, a: 0 },
  // 알파 0이지만 RGB가 0이 아닌 화소: 캔버스(premultiply)를 거치면 RGB가 0으로 바뀐다
  z: { r: 200, g: 100, b: 50, a: 0 },
  k: { r: 8, g: 8, b: 8, a: 255 },
  c: { r: 8, g: 248, b: 248, a: 255 },
  m: { r: 200, g: 8, b: 248, a: 255 },
  h: { r: 10, g: 20, b: 30, a: 128 },
  q: { r: 255, g: 255, b: 255, a: 1 },
};

function grid(rows: readonly string[]): PixelBuffer {
  const height = rows.length;
  const width = rows[0].length;
  const data = new Uint8ClampedArray(width * height * 4);
  rows.forEach((row, y) => {
    if (row.length !== width) throw new Error(`행 ${y}의 길이가 ${width}가 아니다`);
    for (let x = 0; x < width; x++) {
      const c = LEGEND[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      const i = (y * width + x) * 4;
      data[i] = c.r;
      data[i + 1] = c.g;
      data[i + 2] = c.b;
      data[i + 3] = c.a;
    }
  });
  return { width, height, data };
}

/** 범례 색과 RGBA가 정확히 같은 문자로 바꾼다. 범례에 없는 색은 '?' */
function toRows(buf: PixelBuffer): string[] {
  const entries = Object.entries(LEGEND);
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const i = (y * buf.width + x) * 4;
      const d = buf.data;
      const hit = entries.find(([, c]) => c.r === d[i] && c.g === d[i + 1] && c.b === d[i + 2] && c.a === d[i + 3]);
      line += hit === undefined ? '?' : hit[0];
    }
    out.push(line);
  }
  return out;
}

function paint(doc: PixelDocument, layerId: string, frameId: string, rows: readonly string[]): void {
  const cel = documentApi.getCel(doc, layerId, frameId);
  cel.data.set(grid(rows).data);
}

function expectOk(r: ProjectParseResult): PixelDocument {
  if (!r.ok) throw new Error(`ok true를 기대했지만 오류: ${r.error}`);
  return r.doc;
}

function expectError(r: ProjectParseResult): string {
  if (r.ok) throw new Error('ok false를 기대했지만 문서를 돌려받았다');
  return r.error;
}

function jsonObject(text: string): Record<string, unknown> {
  const v: unknown = JSON.parse(text);
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('JSON 객체가 아니다');
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) out[k] = val;
  return out;
}

/** 저장 결과 JSON을 고쳐 다시 문자열로 만든다 */
function mutate(text: string, fn: (o: Record<string, unknown>) => void): string {
  const o = jsonObject(text);
  fn(o);
  return JSON.stringify(o);
}

function celPng(rows: readonly string[]): string {
  return base64Api.encode(pngApi.encode(grid(rows)));
}

// 참고 화풍 8색(손으로 적은 값)
const REF8: RGBA[] = [
  { r: 0x08, g: 0x08, b: 0x08, a: 255 },
  { r: 0x08, g: 0xf8, b: 0xf8, a: 255 },
  { r: 0xc8, g: 0x08, b: 0xf8, a: 255 },
  { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 },
  { r: 0xc8, g: 0xc8, b: 0xd8, a: 255 },
  { r: 0x18, g: 0x18, b: 0x28, a: 255 },
  { r: 0xf8, g: 0xe8, b: 0xc8, a: 255 },
  { r: 0xf8, g: 0xd8, b: 0x08, a: 255 },
];

const REF8_HEX = ['#080808', '#08f8f8', '#c808f8', '#f8f8f8', '#c8c8d8', '#181828', '#f8e8c8', '#f8d808'];

// 셀 격자(4×3). l1/f3, l2/f1은 빈 셀로 둔다
const L1_F1 = ['kcct', 'chzt', 'tttk'];
const L1_F2 = ['tmmt', 'mhhm', 'tmmt'];
const L2_F2 = ['qttt', 'tttt', 'tttc'];
const L2_F3 = ['kkkk', 'kttk', 'kkkk'];

/** 레이어 2개(위 레이어는 숨김·불투명도 0.5·이름 변경), 프레임 3개(100·150·80ms), 팔레트 8색 문서 */
function makeFixture(): PixelDocument {
  const doc = documentApi.create({ width: 4, height: 3, name: 'hero', palette: REF8 });
  doc.layers[0].name = '몸';
  const outline = documentApi.makeLayer(doc, '레이어 2');
  outline.name = '외곽선';
  outline.visible = false;
  outline.opacity = 0.5;
  doc.layers.push(outline);
  doc.frames[0].duration = 100;
  const extraFrames: Frame[] = [
    { id: 'f2', duration: 150 },
    { id: 'f3', duration: 80 },
  ];
  for (const frame of extraFrames) {
    doc.frames.push(frame);
    for (const layer of doc.layers) layer.cels.set(frame.id, bufferApi.create(4, 3));
  }
  doc.tags.push({ name: 'run', from: 0, to: 2, direction: 'pingpong' });
  paint(doc, 'l1', 'f1', L1_F1);
  paint(doc, 'l1', 'f2', L1_F2);
  paint(doc, 'l2', 'f2', L2_F2);
  paint(doc, 'l2', 'f3', L2_F3);
  return doc;
}

describe('projectApi 왕복', () => {
  it('레이어 2개(하나는 숨김·불투명도 0.5·이름 변경), 프레임 3개(100·150·80ms), 반투명 화소, 팔레트 8색인 문서를 serialize→parse하면 이름·크기·팔레트·레이어(id·name·visible·opacity)·프레임(id·duration)·모든 셀 data가 같다', () => {
    const original = makeFixture();
    expect(documentApi.validate(original)).toEqual([]);
    const parsed = expectOk(projectApi.parse(projectApi.serialize(original)));

    expect(parsed.name).toBe('hero');
    expect(parsed.width).toBe(4);
    expect(parsed.height).toBe(3);
    expect(parsed.palette).toEqual(REF8);
    expect(parsed.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity }))).toEqual([
      { id: 'l1', name: '몸', visible: true, opacity: 1 },
      { id: 'l2', name: '외곽선', visible: false, opacity: 0.5 },
    ]);
    expect(parsed.frames).toEqual([
      { id: 'f1', duration: 100 },
      { id: 'f2', duration: 150 },
      { id: 'f3', duration: 80 },
    ]);
    expect(parsed.tags).toEqual([{ name: 'run', from: 0, to: 2, direction: 'pingpong' }]);

    // 셀 화소: 손으로 적은 격자와 비교(반투명 h, 알파 1인 q, 알파 0인데 RGB가 있는 z 포함)
    expect(toRows(documentApi.getCel(parsed, 'l1', 'f1'))).toEqual(['kcct', 'chzt', 'tttk']);
    expect(toRows(documentApi.getCel(parsed, 'l1', 'f2'))).toEqual(['tmmt', 'mhhm', 'tmmt']);
    expect(toRows(documentApi.getCel(parsed, 'l1', 'f3'))).toEqual(['tttt', 'tttt', 'tttt']);
    expect(toRows(documentApi.getCel(parsed, 'l2', 'f1'))).toEqual(['tttt', 'tttt', 'tttt']);
    expect(toRows(documentApi.getCel(parsed, 'l2', 'f2'))).toEqual(['qttt', 'tttt', 'tttc']);
    expect(toRows(documentApi.getCel(parsed, 'l2', 'f3'))).toEqual(['kkkk', 'kttk', 'kkkk']);
    // 바이트 단위로도 원본 셀과 모두 같다
    for (const layer of original.layers) {
      for (const frame of original.frames) {
        const a = documentApi.getCel(original, layer.id, frame.id);
        const b = documentApi.getCel(parsed, layer.id, frame.id);
        expect(bufferApi.equals(a, b), `${layer.id}/${frame.id}`).toBe(true);
      }
    }
    expect(documentApi.validate(parsed)).toEqual([]);
  });

  it('반투명 화소 (10,20,30,128)의 RGB가 왕복 뒤에도 바뀌지 않는다', () => {
    const doc = makeFixture();
    const parsed = expectOk(projectApi.parse(projectApi.serialize(doc)));
    const cel = documentApi.getCel(parsed, 'l1', 'f1');
    // (1,1)은 h
    expect(Array.from(cel.data.subarray((1 * 4 + 1) * 4, (1 * 4 + 1) * 4 + 4))).toEqual([10, 20, 30, 128]);
  });

  it('serialize 결과는 계약 ProjectFileV1 모양이고 팔레트는 소문자 hex 문자열이다', () => {
    const obj = jsonObject(projectApi.serialize(makeFixture()));
    expect(obj).toMatchObject({
      format: 'pixel-editor-project',
      version: 1,
      name: 'hero',
      width: 4,
      height: 3,
      palette: REF8_HEX,
      layers: [
        { id: 'l1', name: '몸', visible: true, opacity: 1 },
        { id: 'l2', name: '외곽선', visible: false, opacity: 0.5 },
      ],
      frames: [
        { id: 'f1', duration: 100 },
        { id: 'f2', duration: 150 },
        { id: 'f3', duration: 80 },
      ],
      tags: [{ name: 'run', from: 0, to: 2, direction: 'pingpong' }],
    });
  });

  it('팔레트에 반투명 색이 있으면 #rrggbbaa로 적고 그대로 읽는다', () => {
    const doc = documentApi.create({ width: 2, height: 2, palette: [{ r: 8, g: 248, b: 248, a: 128 }] });
    const text = projectApi.serialize(doc);
    expect(jsonObject(text).palette).toEqual(['#08f8f880']);
    expect(expectOk(projectApi.parse(text)).palette).toEqual([{ r: 8, g: 248, b: 248, a: 128 }]);
  });

  it('1×1 문서, 레이어·프레임이 하나뿐인 문서도 왕복하면 같다', () => {
    const doc = documentApi.create({ width: 1, height: 1, name: 'dot' });
    paint(doc, 'l1', 'f1', ['h']);
    const parsed = expectOk(projectApi.parse(projectApi.serialize(doc)));
    expect(parsed.width).toBe(1);
    expect(parsed.height).toBe(1);
    expect(parsed.layers.map((l) => l.id)).toEqual(['l1']);
    expect(parsed.frames).toEqual([{ id: 'f1', duration: 100 }]);
    expect(toRows(documentApi.getCel(parsed, 'l1', 'f1'))).toEqual(['h']);
    expect(parsed.palette).toEqual(doc.palette);
    expect(documentApi.validate(parsed)).toEqual([]);
  });

  it('serialize는 문서를 바꾸지 않는다', () => {
    const doc = makeFixture();
    const before = documentApi.clone(doc);
    projectApi.serialize(doc);
    expect(doc.layers.map((l) => l.id)).toEqual(before.layers.map((l) => l.id));
    for (const layer of doc.layers) {
      for (const frame of doc.frames) {
        expect(bufferApi.equals(documentApi.getCel(doc, layer.id, frame.id), documentApi.getCel(before, layer.id, frame.id))).toBe(true);
      }
    }
  });
});

describe('projectApi 빈 셀', () => {
  it('빈 셀은 serialize 결과의 cels 배열에 없다', () => {
    const obj = jsonObject(projectApi.serialize(makeFixture()));
    // l1/f3, l2/f1은 빈 셀이라 빠진다. 순서는 레이어 순서, 그 안에서 프레임 순서
    expect(obj.cels).toEqual([
      { layer: 'l1', frame: 0, png: expect.any(String) },
      { layer: 'l1', frame: 1, png: expect.any(String) },
      { layer: 'l2', frame: 1, png: expect.any(String) },
      { layer: 'l2', frame: 2, png: expect.any(String) },
    ]);
  });

  it('모든 셀이 빈 문서는 cels가 []이고, 불러오면 문서 크기의 투명 셀로 채운다', () => {
    const doc = documentApi.create({ width: 3, height: 2 });
    const text = projectApi.serialize(doc);
    expect(jsonObject(text).cels).toEqual([]);
    const parsed = expectOk(projectApi.parse(text));
    const cel = documentApi.getCel(parsed, 'l1', 'f1');
    expect(cel.width).toBe(3);
    expect(cel.height).toBe(2);
    expect(toRows(cel)).toEqual(['ttt', 'ttt']);
  });

  it('셀 PNG의 base64를 디코딩하면 문서 크기의 PNG다', () => {
    const obj = jsonObject(projectApi.serialize(makeFixture()));
    const cels = obj.cels;
    if (!Array.isArray(cels)) throw new Error('cels가 배열이 아니다');
    const first: unknown = cels[0];
    if (typeof first !== 'object' || first === null || !('png' in first) || typeof first.png !== 'string') {
      throw new Error('첫 셀에 png 문자열이 없다');
    }
    const decoded = pngApi.decode(base64Api.decode(first.png));
    expect(decoded.width).toBe(4);
    expect(decoded.height).toBe(3);
    expect(toRows(decoded)).toEqual(['kcct', 'chzt', 'tttk']);
  });
});

describe('projectApi 오류', () => {
  const base = projectApi.serialize(makeFixture());

  it('시험 기준 파일은 오류 없이 읽힌다', () => {
    expectOk(projectApi.parse(base));
  });

  it("version이 2인 파일은 ok false이고 error 문구에 '2'가 들어간다. JSON이 아닌 문자열과 format이 다른 파일도 ok false다", () => {
    const v2 = expectError(
      projectApi.parse(
        mutate(base, (o) => {
          o.version = 2;
        }),
      ),
    );
    expect(v2).toContain('2');
    expect(v2).toMatch(/[가-힣]/);

    expect(expectError(projectApi.parse('{"format": "pixel-editor-project", '))).toMatch(/JSON/);
    expect(expectError(projectApi.parse('이것은 JSON이 아니다'))).toMatch(/[가-힣]/);

    const other = expectError(
      projectApi.parse(
        mutate(base, (o) => {
          o.format = 'aseprite';
        }),
      ),
    );
    expect(other).toMatch(/[가-힣]/);
  });

  it('version 오류 문구에는 파일의 version 값이 들어간다(37)', () => {
    const err = expectError(
      projectApi.parse(
        mutate(base, (o) => {
          o.version = 37;
        }),
      ),
    );
    expect(err).toContain('37');
  });

  it('version이 높은 파일은 다른 필드가 잘못되어 있어도 버전 오류를 알린다', () => {
    const err = expectError(
      projectApi.parse(
        mutate(base, (o) => {
          o.version = 2;
          o.width = 0;
          delete o.cels;
        }),
      ),
    );
    expect(err).toContain('버전(2)');
  });

  it('format이 다르고 version도 높은 파일은 format 오류를 먼저 알린다', () => {
    const err = expectError(
      projectApi.parse(
        mutate(base, (o) => {
          o.format = 'other';
          o.version = 9;
        }),
      ),
    );
    expect(err).toContain('other');
  });

  it('셀 PNG 크기가 문서 크기와 다른 파일은 ok false다', () => {
    const narrow = expectError(
      projectApi.parse(
        mutate(base, (o) => {
          o.cels = [{ layer: 'l1', frame: 0, png: celPng(['kc', 'ck']) }];
        }),
      ),
    );
    expect(narrow).toContain('2×2');
    expect(narrow).toContain('4×3');

    // 너비는 같고 높이만 다른 경우
    const tall = expectError(
      projectApi.parse(
        mutate(base, (o) => {
          o.cels = [{ layer: 'l1', frame: 0, png: celPng(['kcct', 'chzt', 'tttk', 'tttt']) }];
        }),
      ),
    );
    expect(tall).toContain('4×4');
  });

  // [설명, 오류 문구에 들어가야 할 부분, 기준 파일을 고치는 함수]
  const badCases: readonly [string, string, (o: Record<string, unknown>) => void][] = [
    ['최상위 값에 필드가 하나도 없다', 'format', (o) => {
      for (const k of Object.keys(o)) delete o[k];
    }],
    ['version이 문자열이다', 'version', (o) => {
      o.version = '1';
    }],
    ['version이 0이다', 'version', (o) => {
      o.version = 0;
    }],
    ['name이 없다', 'name', (o) => {
      delete o.name;
    }],
    ['width가 0이다', 'width', (o) => {
      o.width = 0;
    }],
    ['width가 513이다', 'width', (o) => {
      o.width = 513;
    }],
    ['height가 31.5다', 'height', (o) => {
      o.height = 31.5;
    }],
    ['팔레트에 색 문자열이 아닌 값(zzz)이 있다', 'zzz', (o) => {
      o.palette = ['#080808', 'zzz'];
    }],
    ['팔레트 색에 #이 없다', '080808', (o) => {
      o.palette = ['080808'];
    }],
    ['팔레트가 배열이 아니다', 'palette', (o) => {
      o.palette = '#080808';
    }],
    ['레이어가 0개다', '레이어가 하나도', (o) => {
      o.layers = [];
    }],
    ['레이어 id가 겹친다', "'l1'", (o) => {
      o.layers = [
        { id: 'l1', name: 'a', visible: true, opacity: 1 },
        { id: 'l1', name: 'b', visible: true, opacity: 1 },
      ];
      o.cels = [];
    }],
    ['레이어 불투명도가 1.5다', 'opacity', (o) => {
      o.layers = [{ id: 'l1', name: 'a', visible: true, opacity: 1.5 }];
      o.cels = [];
    }],
    ['레이어 visible이 문자열이다', 'visible', (o) => {
      o.layers = [{ id: 'l1', name: 'a', visible: 'yes', opacity: 1 }];
      o.cels = [];
    }],
    ['프레임이 0개다', '프레임이 하나도', (o) => {
      o.frames = [];
      o.tags = [];
      o.cels = [];
    }],
    ['프레임 시간이 5ms다', 'duration', (o) => {
      o.frames = [{ id: 'f1', duration: 5 }, { id: 'f2', duration: 150 }, { id: 'f3', duration: 80 }];
    }],
    ['프레임 id가 겹친다', "'f1'", (o) => {
      o.frames = [{ id: 'f1', duration: 100 }, { id: 'f1', duration: 150 }, { id: 'f3', duration: 80 }];
    }],
    ['프레임 id가 없다', 'id', (o) => {
      o.frames = [{ duration: 100 }, { id: 'f2', duration: 150 }, { id: 'f3', duration: 80 }];
    }],
    ['태그 끝 프레임이 범위 밖이다', '0~3', (o) => {
      o.tags = [{ name: 'run', from: 0, to: 3, direction: 'forward' }];
    }],
    ['태그 방향이 정해진 값이 아니다', 'sideways', (o) => {
      o.tags = [{ name: 'run', from: 0, to: 1, direction: 'sideways' }];
    }],
    ['셀의 layer id가 레이어 목록에 없다', 'l9', (o) => {
      o.cels = [{ layer: 'l9', frame: 0, png: celPng(L1_F1) }];
    }],
    ['셀의 frame 인덱스가 프레임 수와 같다(3)', 'frame 값(3)', (o) => {
      o.cels = [{ layer: 'l1', frame: 3, png: celPng(L1_F1) }];
    }],
    ['셀의 frame 인덱스가 -1이다', 'frame 값(-1)', (o) => {
      o.cels = [{ layer: 'l1', frame: -1, png: celPng(L1_F1) }];
    }],
    ['셀의 frame이 정수가 아니다', 'frame 값(0.5)', (o) => {
      o.cels = [{ layer: 'l1', frame: 0.5, png: celPng(L1_F1) }];
    }],
    ['같은 셀이 두 번 있다', '두 번 이상', (o) => {
      o.cels = [
        { layer: 'l1', frame: 0, png: celPng(L1_F1) },
        { layer: 'l1', frame: 0, png: celPng(L1_F2) },
      ];
    }],
    ['셀 png가 base64가 아니다', 'base64', (o) => {
      o.cels = [{ layer: 'l1', frame: 0, png: 'iVBOR*' }];
    }],
    ['셀 png가 PNG가 아니다', 'PNG', (o) => {
      o.cels = [{ layer: 'l1', frame: 0, png: 'AAAAAAAA' }];
    }],
    ['셀 png가 문자열이 아니다', 'png 값은 문자열', (o) => {
      o.cels = [{ layer: 'l1', frame: 0, png: 12 }];
    }],
    ['cels가 없다', 'cels', (o) => {
      delete o.cels;
    }],
  ];

  it.each(badCases)('필드가 잘못되면 ok false와 한국어 오류를 돌려준다: %s', (_label, part, fn) => {
    const err = expectError(projectApi.parse(mutate(base, fn)));
    expect(err).toMatch(/[가-힣]/);
    expect(err).toContain(part);
  });

  it.each([['null'], ['[1, 2]'], ['"text"'], ['42'], ['']])('최상위 값이 객체가 아니면 ok false다: %s', (text) => {
    expect(expectError(projectApi.parse(text))).toMatch(/[가-힣]/);
  });
});

describe('projectApi 이름', () => {
  it('이름이 빈 문자열인 파일을 열면 새 문서 기본 이름(sprite)을 쓴다', () => {
    const base = projectApi.serialize(makeFixture());
    const doc = expectOk(
      projectApi.parse(
        mutate(base, (o) => {
          o.name = '  ';
        }),
      ),
    );
    expect(doc.name).toBe('sprite');
  });

  it('공백이 들어간 한글 이름도 그대로 왕복한다', () => {
    const doc = makeFixture();
    doc.name = '달리기 캐릭터';
    expect(expectOk(projectApi.parse(projectApi.serialize(doc))).name).toBe('달리기 캐릭터');
  });
});

describe('projectApi.filename', () => {
  it('파일 이름은 {줄기}.pxe.json이고, 거를 문자가 없는 이름은 문서 이름 그대로 쓴다', () => {
    expect(projectApi.filename(makeFixture())).toBe('hero.pxe.json');
    expect(projectApi.filename(documentApi.create({ width: 8, height: 8 }))).toBe('sprite.pxe.json');
    const korean = makeFixture();
    korean.name = '달리기 캐릭터';
    expect(projectApi.filename(korean)).toBe('달리기 캐릭터.pxe.json');
  });

  it("projectApi.filename은 이름 'a:b' 문서에서 'a_b.pxe.json', 이름이 공백뿐인 문서에서 'sprite.pxe.json'이고, serialize 결과를 parse한 문서의 name은 'a:b' 그대로다", () => {
    const doc = makeFixture();
    doc.name = 'a:b';
    expect(projectApi.filename(doc)).toBe('a_b.pxe.json');
    const text = projectApi.serialize(doc);
    // 파일 안의 name 필드는 거르지 않은 원래 이름이다
    expect(jsonObject(text).name).toBe('a:b');
    expect(expectOk(projectApi.parse(text)).name).toBe('a:b');
    // filename은 문서 이름을 바꾸지 않는다
    expect(doc.name).toBe('a:b');

    const blank = makeFixture();
    blank.name = '   ';
    expect(projectApi.filename(blank)).toBe('sprite.pxe.json');
  });

  it("예약 문자·제어 문자·앞뒤 '.'이 든 이름도 줄기 규칙을 따른다", () => {
    const doc = makeFixture();
    // 탭은 제어 문자라 '_'가 되고, 앞뒤 '.'은 지워진다
    doc.name = '.hero/run\t1.';
    expect(projectApi.filename(doc)).toBe('hero_run_1.pxe.json');
    doc.name = '...';
    expect(projectApi.filename(doc)).toBe('sprite.pxe.json');
  });
});

// ─────────────────────────────────────────────────────────────
// 셀 PNG의 첫 청크가 IHDR이 아닐 때(fix-io-filenames)
// 16~23바이트를 크기로 읽으면 '문서 크기와 다르다'는 엉뚱한 문구가 난다
// ─────────────────────────────────────────────────────────────

function celBytes(rows: readonly string[]): Uint8Array {
  return pngApi.encode(grid(rows));
}

/** 12~15바이트(첫 청크 이름)를 바꾼 사본 */
function renameFirstChunk(bytes: Uint8Array, name: string): Uint8Array {
  const out = bytes.slice();
  for (let i = 0; i < 4; i++) out[12 + i] = name.charCodeAt(i);
  return out;
}

/** pngApi.decode가 내는 오류 문구. 성공하면 시험 자료가 잘못된 것이다 */
function decodeError(bytes: Uint8Array): string {
  try {
    pngApi.decode(bytes);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error('decode가 성공했다. 시험 자료가 잘못되었다');
}

function withCel(text: string, bytes: Uint8Array): string {
  return mutate(text, (o) => {
    o.cels = [{ layer: 'l1', frame: 0, png: base64Api.encode(bytes) }];
  });
}

describe('projectApi 셀 PNG 머리글', () => {
  const base = projectApi.serialize(makeFixture());

  it("셀 PNG의 바이트 12~15를 'IHDR'이 아닌 이름으로 바꾼 프로젝트 파일을 parse하면 ok false이고 error 문구에 '문서 크기'가 들어가지 않는다", () => {
    // 문서와 같은 4×3 셀
    const same = renameFirstChunk(celBytes(L1_F1), 'IHDX');
    const sameErr = expectError(projectApi.parse(withCel(base, same)));
    expect(sameErr).not.toContain('문서 크기');
    expect(sameErr).toContain(decodeError(same));

    // 문서와 크기가 다른 2×2 셀: 16~23바이트를 크기로 읽으면 '2×2'가 '4×3'과 다르다는 문구가 난다
    const other = renameFirstChunk(celBytes(['kc', 'ck']), 'abcd');
    const otherErr = expectError(projectApi.parse(withCel(base, other)));
    expect(otherErr).not.toContain('문서 크기');
    expect(otherErr).toContain(decodeError(other));
    expect(otherErr).toMatch(/[가-힣]/);
  });

  it('IHDR 앞에 다른 청크가 끼어 16~23바이트가 크기가 아닌 셀 PNG도 decode 오류 문구를 낸다', () => {
    const png = celBytes(L1_F1);
    // 서명 뒤에 길이 8의 tEXt 청크를 넣는다. 본문 0,0,1,0,0,0,1,0을 크기로 읽으면 256×256이다
    const inserted = new Uint8Array(png.length + 20);
    inserted.set(png.subarray(0, 8), 0);
    inserted.set([0, 0, 0, 8], 8);
    inserted.set([116, 69, 88, 116], 12);
    inserted.set([0, 0, 1, 0, 0, 0, 1, 0], 16);
    inserted.set([0, 0, 0, 0], 24);
    inserted.set(png.subarray(8), 28);
    const err = expectError(projectApi.parse(withCel(base, inserted)));
    expect(err).not.toContain('문서 크기');
    expect(err).not.toContain('256×256');
    expect(err).toContain(decodeError(inserted));
  });

  it('IHDR 이름이 있어도 길이 필드가 13이 아니면 크기를 읽지 않고 decode 오류 문구를 낸다', () => {
    const png = celBytes(['kc', 'ck']).slice();
    png.set([0, 0, 0, 14], 8);
    const err = expectError(projectApi.parse(withCel(base, png)));
    expect(err).not.toContain('문서 크기');
    expect(err).toContain(decodeError(png));
  });

  it('IHDR이 올바른 셀 PNG는 크기가 다르면 여전히 문서 크기 오류를 낸다', () => {
    const err = expectError(projectApi.parse(withCel(base, celBytes(['kc', 'ck']))));
    expect(err).toContain('문서 크기');
    expect(err).toContain('2×2');
    expect(err).toContain('4×3');
  });
});

describe('projectApi와 색 문자열 규칙', () => {
  it('저장한 팔레트 문자열은 colorApi.parseHex로 다시 읽힌다', () => {
    const obj = jsonObject(projectApi.serialize(makeFixture()));
    const palette = obj.palette;
    if (!Array.isArray(palette)) throw new Error('palette가 배열이 아니다');
    expect(palette.map((s: unknown) => (typeof s === 'string' ? colorApi.parseHex(s) : null))).toEqual(REF8);
  });
});
