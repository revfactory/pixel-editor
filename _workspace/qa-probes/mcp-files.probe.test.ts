// QA 확인용 테스트(mcp-files 1회차). 구현 테스트가 다루지 않은 경계 경우를 따로 확인한다.
// 임시 폴더는 프로젝트 안 _workspace/tmp/qa-mcp-files-* 에 만들고 테스트마다 지운다.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mcpFilesApi } from '../../src/mcp/files';
import { MCP_READ_MAX_BYTES } from '../../src/mcp/types';
import type { McpFiles } from '../../src/mcp/types';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP_BASE = path.join(PROJECT_ROOT, '_workspace', 'tmp');

let base = '';
let R = '';
let realR = '';
let outside = '';
let files: McpFiles;

beforeEach(() => {
  mkdirSync(TMP_BASE, { recursive: true });
  base = mkdtempSync(path.join(TMP_BASE, 'qa-mcp-files-'));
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

async function rejects(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error('거부되어야 하는데 성공했다');
}

describe('Q1 경로 밖 판정 경계', () => {
  it('연쇄 링크(R/a → R/b, R/b → 밖)는 거부한다', async () => {
    symlinkSync(outside, path.join(R, 'b'));
    symlinkSync(path.join(R, 'b'), path.join(R, 'a'));
    expect(() => files.resolve('a/x.png')).toThrow(Error);
    await rejects(files.write('a/x.png', 'z', true));
    expect(readdirSync(outside)).toEqual([]);
  });

  it("상대 링크 R/up → '..' 는 거부하고, R/rel → 'sub'(안쪽 상대 링크)는 허용한다", async () => {
    symlinkSync('..', path.join(R, 'up'));
    expect(() => files.resolve('up/x.png')).toThrow(Error);
    await rejects(files.write('up/x.png', 'z', true));
    expect(existsSync(path.join(base, 'x.png'))).toBe(false);

    mkdirSync(path.join(R, 'sub'));
    symlinkSync('sub', path.join(R, 'rel'));
    const res = await files.write('rel/ok.txt', 'ok', false);
    expect(res.bytes).toBe(2);
    expect(readFileSync(path.join(R, 'sub', 'ok.txt'), 'utf8')).toBe('ok');
  });

  it('링크 폴더 밖의 기존 파일을 링크 경로로 읽거나 덮어쓰지 못한다', async () => {
    writeFileSync(path.join(outside, 'secret.txt'), '원본');
    symlinkSync(outside, path.join(R, 'link'));
    await rejects(files.readText('link/secret.txt'));
    await rejects(files.write('link/secret.txt', '바뀜', true));
    await rejects(files.checkWritable('link/secret.txt', false));
    expect(readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('원본');
  });

  it('순환 링크는 멈추지 않고 Error를 낸다', async () => {
    symlinkSync(path.join(R, 'loop'), path.join(R, 'loop'));
    expect(() => files.resolve('loop')).toThrow(Error);
    expect(() => files.resolve('loop/x.png')).toThrow(Error);
    await rejects(files.write('loop/x.png', 'z', true));
  });

  it('밖 경로 거부 문구에 받은 경로와 root가 모두 있다(계약 주석)', () => {
    const msgs: string[] = [];
    for (const p of ['../x.png', path.join(outside, 'x.png'), 'a/../../x.png']) {
      try {
        files.resolve(p);
      } catch (err) {
        msgs.push(err instanceof Error ? err.message : String(err));
      }
    }
    expect(msgs).toHaveLength(3);
    for (const m of msgs) {
      expect(m).toContain(realR);
      expect(m).toContain('상대 경로');
    }
  });

  it('빈 경로 거부 문구(참고: root 포함 여부 기록)', () => {
    let msg = '';
    try {
      files.resolve('');
    } catch (err) {
      msg = err instanceof Error ? err.message : String(err);
    }
    expect(msg).toContain('상대 경로');
    // 계약 주석은 빈 경로에도 root를 넣으라고 읽힐 수 있다. 실제 값을 기록한다
    expect({ hasRoot: msg.includes(realR) }).toEqual({ hasRoot: false });
  });

  it('root 별칭(심볼릭 링크)을 거친 절대 경로는 거부한다(구현 보고와 같은지 확인)', () => {
    const alias = path.join(base, 'alias');
    symlinkSync(R, alias);
    const viaAlias = mcpFilesApi.create(alias);
    expect(() => viaAlias.resolve(path.join(alias, 'x.png'))).toThrow(Error);
    expect(viaAlias.resolve('x.png')).toBe(path.join(realR, 'x.png'));
  });
});

describe('Q2 쓰기 동작', () => {
  it("overwrite false 동시 쓰기 두 번: 하나만 성공하고 내용은 성공한 쪽이다('wx')", async () => {
    const results = await Promise.allSettled([
      files.write('race/a.txt', 'first', false),
      files.write('race/a.txt', 'second', false),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const bad = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    const content = readFileSync(path.join(R, 'race/a.txt'), 'utf8');
    const winner = results[0].status === 'fulfilled' ? 'first' : 'second';
    expect(content).toBe(winner);
    const reason = (bad[0] as PromiseRejectedResult).reason;
    expect(reason instanceof Error ? reason.message : '').toContain('overwrite');
  });

  it('Uint8Array 부분 뷰는 뷰 범위만 쓰고 bytes는 뷰 길이다', async () => {
    const backing = new Uint8Array([9, 9, 1, 2, 3, 9]);
    const view = new Uint8Array(backing.buffer, 2, 3);
    const res = await files.write('view.bin', view, false);
    expect(res.bytes).toBe(3);
    expect([...readFileSync(path.join(R, 'view.bin'))]).toEqual([1, 2, 3]);
  });

  it('기존 파일에 overwrite false로 거부되면 새 폴더도 만들지 않는다', async () => {
    await files.write('k/a.txt', 'a', false);
    await rejects(files.write('k/a.txt', 'b', false));
    expect(readdirSync(path.join(R, 'k'))).toEqual(['a.txt']);
  });

  it('특수 파일(FIFO)은 읽기·쓰기 모두 바로 Error다(멈추지 않는다)', async () => {
    const fifo = path.join(R, 'pipe');
    execFileSync('mkfifo', [fifo]);
    await rejects(files.readText('pipe'));
    await rejects(files.write('pipe', 'a', true));
    await rejects(files.checkWritable('pipe', true));
  });

  it('하드 링크: R 안의 하드 링크로 R 밖 파일 내용을 바꿀 수 있는지 기록한다', async () => {
    const secret = path.join(outside, 'secret.txt');
    writeFileSync(secret, '원본');
    linkSync(secret, path.join(R, 'hl.txt'));
    let threw = false;
    try {
      await files.write('hl.txt', '바뀜', true);
    } catch {
      threw = true;
    }
    // 현재 동작 기록: 거부하지 않고 밖 파일까지 바뀐다
    expect({ threw, outside: readFileSync(secret, 'utf8') }).toEqual({ threw: false, outside: '바뀜' });
  });
});

describe('Q3 읽기 경계', () => {
  it('정확히 MCP_READ_MAX_BYTES 크기는 읽고, 1바이트 넘으면 Error다', async () => {
    const f = path.join(R, 'edge.txt');
    writeFileSync(f, '');
    truncateSync(f, MCP_READ_MAX_BYTES);
    const text = await files.readText('edge.txt');
    expect(text.length).toBe(MCP_READ_MAX_BYTES);
    truncateSync(f, MCP_READ_MAX_BYTES + 1);
    await rejects(files.readText('edge.txt'));
    expect(statSync(f).size).toBe(MCP_READ_MAX_BYTES + 1);
  });

  it('잘못된 UTF-8 바이트는 오류 없이 대체 문자로 읽는다(동작 기록)', async () => {
    writeFileSync(path.join(R, 'bad.txt'), new Uint8Array([0x61, 0xff, 0x62]));
    expect(await files.readText('bad.txt')).toBe('a�b');
  });
});
