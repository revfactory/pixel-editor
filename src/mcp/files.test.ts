// mcp-files 수용 기준 검사. 임시 폴더는 프로젝트 안 _workspace/tmp/ 아래에 만들고 테스트마다 지운다.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mcpFilesApi } from './files';
import { MCP_READ_MAX_BYTES } from './types';
import type { McpFiles } from './types';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP_BASE = path.join(PROJECT_ROOT, '_workspace', 'tmp');

/** 테스트마다 새로 만드는 컨테이너. 그 안에 기준 폴더 root와 폴더 밖 대상 outside를 둔다 */
let base = '';
/** 기준 폴더 R(= base/root). R의 부모 폴더는 base다 */
let R = '';
/** realpath(R) */
let realR = '';
/** R 밖의 폴더(= base/outside) */
let outside = '';
let files: McpFiles;
const createdBases: string[] = [];

/** 거부된 Promise의 오류 문구. 거부되지 않으면 테스트를 실패시킨다 */
async function rejectionMessage(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error('거부되어야 하는데 성공했다');
}

/** 동기 호출이 던진 오류 문구. 던지지 않으면 테스트를 실패시킨다 */
function thrownMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error('오류가 나야 하는데 성공했다');
}

beforeAll(() => {
  mkdirSync(TMP_BASE, { recursive: true });
});

beforeEach(() => {
  base = mkdtempSync(path.join(TMP_BASE, 'mcp-files-'));
  createdBases.push(base);
  R = path.join(base, 'root');
  outside = path.join(base, 'outside');
  mkdirSync(R);
  mkdirSync(outside);
  realR = realpathSync(R);
  files = mcpFilesApi.create(R);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

afterAll(() => {
  for (const dir of createdBases) expect(existsSync(dir)).toBe(false);
});

describe('mcpFilesApi.create와 resolve', () => {
  it("create('rel/dir')는 Error다. 기준 폴더 R로 만든 files.resolve('exports/a.png')는 path.join(realpath(R), 'exports/a.png')이고 resolve('a/../b.png')는 path.join(realpath(R), 'b.png')다", () => {
    expect(() => mcpFilesApi.create('rel/dir')).toThrow(Error);
    expect(thrownMessage(() => mcpFilesApi.create('rel/dir'))).toContain('rel/dir');
    expect(files.root).toBe(realR);
    expect(files.resolve('exports/a.png')).toBe(path.join(realR, 'exports/a.png'));
    expect(files.resolve('a/../b.png')).toBe(path.join(realR, 'b.png'));
    // resolve는 파일·폴더를 만들지 않는다
    expect(existsSync(path.join(R, 'exports'))).toBe(false);
  });

  it('create: 없는 절대 경로와 파일 경로는 Error, 심볼릭 링크로 준 기준 폴더는 실제 경로로 바뀐다', () => {
    expect(() => mcpFilesApi.create(path.join(base, 'no-such-dir'))).toThrow(Error);
    const filePath = path.join(base, 'plain.txt');
    writeFileSync(filePath, 'x');
    expect(() => mcpFilesApi.create(filePath)).toThrow(Error);
    const alias = path.join(base, 'alias');
    symlinkSync(R, alias);
    const viaAlias = mcpFilesApi.create(alias);
    expect(viaAlias.root).toBe(realR);
    expect(viaAlias.resolve('x.png')).toBe(path.join(realR, 'x.png'));
  });

  it("resolve: 기준 폴더 안의 절대 경로는 그대로, '.'은 기준 폴더, '..'로 시작하는 파일 이름은 안쪽으로 본다", () => {
    expect(files.resolve(path.join(realR, 'sub/c.png'))).toBe(path.join(realR, 'sub/c.png'));
    expect(files.resolve('.')).toBe(realR);
    expect(files.resolve('..hidden.png')).toBe(path.join(realR, '..hidden.png'));
  });

  it("resolve('../x.png'), resolve(R의 부모 폴더 + '/x.png'), resolve('')는 모두 Error이고, 앞의 두 문구에 받은 경로와 '상대 경로'가 있다", () => {
    const up = '../x.png';
    const upMsg = thrownMessage(() => files.resolve(up));
    expect(upMsg).toContain(up);
    expect(upMsg).toContain('상대 경로');
    expect(upMsg).toContain(realR);

    const parentAbs = path.dirname(R) + '/x.png';
    const absMsg = thrownMessage(() => files.resolve(parentAbs));
    expect(absMsg).toContain(parentAbs);
    expect(absMsg).toContain('상대 경로');

    expect(() => files.resolve('')).toThrow(Error);
    expect(() => files.resolve('   ')).toThrow(Error);
  });

  it('resolve: 중간에서 밖으로 나가는 경로, 다른 절대 경로, NUL 문자가 든 경로는 Error다', () => {
    expect(() => files.resolve('a/../../x.png')).toThrow(Error);
    expect(() => files.resolve('..')).toThrow(Error);
    expect(() => files.resolve('/x.png')).toThrow(Error);
    expect(() => files.resolve(path.join(outside, 'x.png'))).toThrow(Error);
    expect(() => files.resolve('a\0b.png')).toThrow(Error);
  });
});

describe('심볼릭 링크', () => {
  it("R 안에 R 밖 폴더를 가리키는 심볼릭 링크 link를 만들면 resolve('link/x.png')와 write('link/x.png', 'a', true)가 Error이고 링크 대상 폴더에 x.png가 생기지 않는다", async () => {
    symlinkSync(outside, path.join(R, 'link'));
    const msg = thrownMessage(() => files.resolve('link/x.png'));
    expect(msg).toContain('link/x.png');
    expect(msg).toContain('상대 경로');
    expect(() => files.resolve('link')).toThrow(Error);
    expect(() => files.resolve('link/deeper/y.png')).toThrow(Error);

    await rejectionMessage(files.write('link/x.png', 'a', true));
    await rejectionMessage(files.write('link/deeper/y.png', 'a', true));
    await rejectionMessage(files.checkWritable('link/x.png', true));
    expect(existsSync(path.join(outside, 'x.png'))).toBe(false);
    expect(existsSync(path.join(outside, 'deeper'))).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('밖의 파일을 가리키는 링크와 대상이 없는 링크에는 쓰지 않는다', async () => {
    const outsideFile = path.join(outside, 'secret.txt');
    writeFileSync(outsideFile, '원본');
    symlinkSync(outsideFile, path.join(R, 'file-link.txt'));
    await rejectionMessage(files.write('file-link.txt', '바뀜', true));
    await rejectionMessage(files.readText('file-link.txt'));
    expect(readFileSync(outsideFile, 'utf8')).toBe('원본');

    // 대상이 아직 없는 링크: 따라가 쓰면 R 밖에 새 파일이 생긴다
    symlinkSync(path.join(outside, 'new.png'), path.join(R, 'dangling.png'));
    symlinkSync(path.join(outside, 'newdir'), path.join(R, 'dangling-dir'));
    await rejectionMessage(files.write('dangling.png', 'a', true));
    await rejectionMessage(files.write('dangling-dir/x.png', 'a', true));
    expect(readdirSync(outside)).toEqual(['secret.txt']);
  });

  it('R 안의 폴더를 가리키는 링크는 허용한다', async () => {
    mkdirSync(path.join(R, 'real-dir'));
    symlinkSync(path.join(R, 'real-dir'), path.join(R, 'inner-link'));
    expect(files.resolve('inner-link/a.txt')).toBe(path.join(realR, 'inner-link/a.txt'));
    const res = await files.write('inner-link/a.txt', 'ok', false);
    expect(res.bytes).toBe(2);
    expect(readFileSync(path.join(R, 'real-dir/a.txt'), 'utf8')).toBe('ok');
  });
});

describe('write', () => {
  it("write('out/deep/a.txt', '가나', false)는 out/deep 폴더를 만들고 {path: 절대 경로, bytes: 6}을 돌려주며 파일 내용이 '가나'다. Uint8Array([1, 2, 3])을 쓰면 bytes 3이다", async () => {
    expect(existsSync(path.join(R, 'out'))).toBe(false);
    const res = await files.write('out/deep/a.txt', '가나', false);
    expect(res).toEqual({ path: path.join(realR, 'out/deep/a.txt'), bytes: 6 });
    expect(statSync(path.join(R, 'out/deep')).isDirectory()).toBe(true);
    expect(readFileSync(path.join(R, 'out/deep/a.txt'), 'utf8')).toBe('가나');
    expect(statSync(path.join(R, 'out/deep/a.txt')).size).toBe(6);

    const bin = await files.write('bin/data.bin', new Uint8Array([1, 2, 3]), false);
    expect(bin).toEqual({ path: path.join(realR, 'bin/data.bin'), bytes: 3 });
    expect([...readFileSync(path.join(R, 'bin/data.bin'))]).toEqual([1, 2, 3]);
  });

  it('write: 빈 문자열과 빈 Uint8Array는 0바이트 파일이 된다', async () => {
    expect(await files.write('empty.txt', '', false)).toEqual({ path: path.join(realR, 'empty.txt'), bytes: 0 });
    expect(await files.write('empty.bin', new Uint8Array(0), false)).toEqual({
      path: path.join(realR, 'empty.bin'),
      bytes: 0,
    });
    expect(statSync(path.join(R, 'empty.bin')).size).toBe(0);
  });

  it("같은 경로에 write(…, false)를 다시 부르면 Error이고 문구에 그 파일의 절대 경로와 'overwrite'가 있으며 내용이 그대로다. overwrite true면 덮어쓴다. checkWritable은 어떤 경우에도 파일을 만들지 않는다", async () => {
    await files.write('out/deep/a.txt', '가나', false);
    const abs = path.join(realR, 'out/deep/a.txt');

    const msg = await rejectionMessage(files.write('out/deep/a.txt', '다른 내용', false));
    expect(msg).toContain(abs);
    expect(msg).toContain('overwrite');
    expect(readFileSync(abs, 'utf8')).toBe('가나');

    const over = await files.write('out/deep/a.txt', 'abc', true);
    expect(over).toEqual({ path: abs, bytes: 3 });
    expect(readFileSync(abs, 'utf8')).toBe('abc');

    // checkWritable: 새 경로는 통과해도 폴더·파일을 만들지 않는다
    expect(await files.checkWritable('new/dir/b.txt', false)).toBe(path.join(realR, 'new/dir/b.txt'));
    expect(await files.checkWritable('c.txt', true)).toBe(path.join(realR, 'c.txt'));
    expect(existsSync(path.join(R, 'new'))).toBe(false);
    expect(existsSync(path.join(R, 'c.txt'))).toBe(false);
    // 기존 파일: overwrite true면 통과하지만 내용을 바꾸지 않고, false면 Error
    expect(await files.checkWritable('out/deep/a.txt', true)).toBe(abs);
    expect(readFileSync(abs, 'utf8')).toBe('abc');
    const checkMsg = await rejectionMessage(files.checkWritable('out/deep/a.txt', false));
    expect(checkMsg).toContain(abs);
    expect(checkMsg).toContain('overwrite');
    // 거부되는 경로도 아무것도 만들지 않는다
    await rejectionMessage(files.checkWritable('../escape.txt', true));
    expect(existsSync(path.join(base, 'escape.txt'))).toBe(false);
    expect(readdirSync(R).sort()).toEqual(['out']);
  });

  it('폴더 경로에 write하면 Error다. 없는 파일의 readText는 Error이고 문구에 절대 경로가 있다', async () => {
    mkdirSync(path.join(R, 'dir'));
    await rejectionMessage(files.write('dir', 'a', true));
    await rejectionMessage(files.write('dir', 'a', false));
    await rejectionMessage(files.write('.', 'a', true));
    await rejectionMessage(files.checkWritable('dir', true));
    expect(readdirSync(path.join(R, 'dir'))).toEqual([]);

    const missingMsg = await rejectionMessage(files.readText('missing.txt'));
    expect(missingMsg).toContain(path.join(realR, 'missing.txt'));
    const missingDeepMsg = await rejectionMessage(files.readText('no/such/dir/x.txt'));
    expect(missingDeepMsg).toContain(path.join(realR, 'no/such/dir/x.txt'));
  });

  it('write: 상위 경로가 파일이면 Error이고 아무것도 바꾸지 않는다', async () => {
    writeFileSync(path.join(R, 'a.txt'), '파일');
    const msg = await rejectionMessage(files.write('a.txt/b.txt', 'x', true));
    expect(msg).toContain(path.join(realR, 'a.txt'));
    await rejectionMessage(files.checkWritable('a.txt/b/c.txt', false));
    expect(readFileSync(path.join(R, 'a.txt'), 'utf8')).toBe('파일');
  });

  it('write: 폴더 밖 경로는 Error이고 R의 부모 폴더에 파일이 생기지 않는다', async () => {
    await rejectionMessage(files.write('../x.png', 'a', true));
    await rejectionMessage(files.write(path.dirname(R) + '/y.png', 'a', true));
    expect(readdirSync(base).sort()).toEqual(['outside', 'root']);
  });
});

describe('readText', () => {
  it('readText: write로 쓴 UTF-8 문자열을 그대로 읽는다', async () => {
    const text = '{"name":"주인공","w":32}\n';
    await files.write('proj/hero.pxe.json', text, false);
    expect(await files.readText('proj/hero.pxe.json')).toBe(text);
    expect(await files.readText(path.join(realR, 'proj/hero.pxe.json'))).toBe(text);
  });

  it('readText: 앞에 붙은 UTF-8 BOM은 떼어 낸다', async () => {
    writeFileSync(path.join(R, 'bom.hex'), new Uint8Array([0xef, 0xbb, 0xbf, 0x66, 0x66, 0x30, 0x30, 0x30, 0x30]));
    expect(await files.readText('bom.hex')).toBe('ff0000');
  });

  it('readText: 폴더와 폴더 밖 경로는 Error다', async () => {
    mkdirSync(path.join(R, 'dir'));
    const dirMsg = await rejectionMessage(files.readText('dir'));
    expect(dirMsg).toContain(path.join(realR, 'dir'));
    writeFileSync(path.join(base, 'parent.txt'), '밖');
    await rejectionMessage(files.readText('../parent.txt'));
    await rejectionMessage(files.readText(path.join(base, 'parent.txt')));
  });

  it('readText: 크기가 MCP_READ_MAX_BYTES를 넘으면 Error다', async () => {
    const big = path.join(R, 'big.txt');
    writeFileSync(big, '');
    // 희소 파일로 늘려 실제 32MB를 쓰지 않는다
    truncateSync(big, MCP_READ_MAX_BYTES + 1);
    const msg = await rejectionMessage(files.readText('big.txt'));
    expect(msg).toContain(path.join(realR, 'big.txt'));
    expect(msg).toContain(String(MCP_READ_MAX_BYTES));
  });
});

describe('출력과 정리', () => {
  it('src/mcp/files.ts에 console.log·console.info·console.debug 호출이 없다(파일 검색). 테스트가 만든 임시 폴더가 테스트 뒤 남지 않는다', () => {
    const source = readFileSync(fileURLToPath(new URL('./files.ts', import.meta.url)), 'utf8');
    expect(source.length).toBeGreaterThan(0);
    expect(source.match(/console\s*\.\s*(log|info|debug)\b/g)).toBeNull();
    // stdout에 직접 쓰는 우회 경로도 없어야 한다
    expect(source.includes('process.stdout')).toBe(false);

    // 지금 테스트의 폴더를 뺀 앞선 테스트의 임시 폴더는 모두 지워졌다(afterAll이 이 테스트 폴더까지 다시 확인한다)
    const previous = createdBases.filter((d) => d !== base);
    expect(previous.length).toBeGreaterThan(5);
    for (const dir of previous) expect(existsSync(dir)).toBe(false);
    // 임시 폴더는 프로젝트 안 _workspace/tmp 아래에 만든다
    expect(path.relative(TMP_BASE, base).startsWith('..')).toBe(false);
  });
});
