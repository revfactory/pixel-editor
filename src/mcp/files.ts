// MCP 서버의 파일 입출력. 모든 경로를 기준 폴더(프로젝트 폴더) 안으로 제한한다.
// MCP 도구가 쓰는 파일은 Claude Code의 파일 권한 확인을 거치지 않으므로 이 모듈이 마지막 확인 지점이다.
// Node에서만 실행된다(node:fs, node:path). 표준 출력은 MCP 프로토콜 전용이라 여기서는 아무것도 출력하지 않는다.
import { lstatSync, realpathSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MCP_READ_MAX_BYTES } from './types';
import type { McpFiles, McpFilesApi, McpWriteResult } from './types';

const RELATIVE_HINT = '프로젝트 폴더 기준 상대 경로를 쓴다(예: exports/hero.png)';

/** Node fs 오류의 code 값. 오류 객체가 아니거나 code가 없으면 undefined */
function errorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
  const code: unknown = err.code;
  return typeof code === 'string' ? code : undefined;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 경로가 없음을 뜻하는 오류인지. 중간 경로가 파일이면 ENOTDIR가 난다 */
function isMissing(err: unknown): boolean {
  const code = errorCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** target이 root 자신이거나 그 아래인지. '..x.png'처럼 '..'로 시작하는 파일 이름은 안쪽으로 본다 */
function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

/**
 * abs에서 위로 올라가며 처음 존재하는 경로를 찾는다(자기 자신 포함).
 * existsSync는 대상이 없는 심볼릭 링크를 "없음"으로 보므로 lstat으로 링크 자체의 존재를 본다.
 * 그렇지 않으면 폴더 밖을 가리키는 끊긴 링크를 지나 그 너머에 파일이 만들어진다.
 */
function nearestExisting(abs: string): string {
  let cur = abs;
  for (;;) {
    try {
      lstatSync(cur);
      return cur;
    } catch (err) {
      if (!isMissing(err)) throw new Error(`경로를 확인하지 못했다: ${cur} (${errorText(err)})`);
    }
    const parent = path.dirname(cur);
    // 파일 시스템 루트까지 없으면 그 루트를 돌려준다(루트는 항상 있다)
    if (parent === cur) return cur;
    cur = parent;
  }
}

/** 없으면 undefined. stat은 링크를 따라가므로 resolve 뒤에만 부른다 */
async function statOrUndefined(abs: string): Promise<Stats | undefined> {
  try {
    return await stat(abs);
  } catch (err) {
    if (isMissing(err)) return undefined;
    throw new Error(`경로를 확인하지 못했다: ${abs} (${errorText(err)})`);
  }
}

function createFiles(root: string): McpFiles {
  const outsideError = (p: string, detail: string): Error =>
    new Error(`경로가 프로젝트 폴더 밖이다: "${p}"${detail} (프로젝트 폴더: ${root}). ${RELATIVE_HINT}`);

  function resolve(p: string): string {
    if (typeof p !== 'string' || p.trim() === '') {
      throw new Error(`경로가 비어 있다. ${RELATIVE_HINT}`);
    }
    if (p.includes('\0')) {
      throw new Error(`경로에 NUL 문자가 있다: ${JSON.stringify(p)}. ${RELATIVE_HINT}`);
    }
    const abs = path.resolve(root, p);
    if (!isInside(root, abs)) throw outsideError(p, ` → ${abs}`);

    // 글자로는 안쪽이어도 중간 폴더나 파일 자체가 폴더 밖을 가리키는 심볼릭 링크일 수 있다.
    // 아직 없는 부분은 이 모듈이 mkdir·writeFile로 새로 만드므로, 존재하는 가장 가까운 경로만 실제 경로로 확인하면 된다.
    const existing = nearestExisting(abs);
    let real: string;
    try {
      real = realpathSync(existing);
    } catch (err) {
      // 대상이 없는 링크나 순환 링크. 따라가면 어디에 쓰일지 알 수 없으므로 거부한다
      throw outsideError(p, `: 심볼릭 링크 ${existing}의 대상을 확인할 수 없다(${errorText(err)})`);
    }
    if (!isInside(root, real)) {
      throw outsideError(p, `: ${existing}이(가) 심볼릭 링크로 ${real}을(를) 가리킨다`);
    }
    return abs;
  }

  async function checkWritable(p: string, overwrite: boolean): Promise<string> {
    const abs = resolve(p);
    const st = await statOrUndefined(abs);
    if (st) {
      if (st.isDirectory()) {
        throw new Error(`폴더에는 쓸 수 없다: ${abs}. 파일 이름까지 적는다(예: exports/hero.png)`);
      }
      if (!st.isFile()) {
        throw new Error(`일반 파일이 아니라 쓸 수 없다: ${abs}`);
      }
      if (overwrite !== true) {
        throw new Error(`파일이 이미 있다: ${abs}. 덮어쓰려면 overwrite: true로 다시 부른다`);
      }
      return abs;
    }
    // 새 파일: 가장 가까운 상위 경로가 파일이면 mkdir가 낯선 오류를 내므로 먼저 알린다
    const ancestor = nearestExisting(path.dirname(abs));
    const ancestorStat = await statOrUndefined(ancestor);
    if (!ancestorStat || !ancestorStat.isDirectory()) {
      throw new Error(`상위 경로가 폴더가 아니다: ${ancestor}. 쓰려는 경로: ${abs}`);
    }
    return abs;
  }

  async function write(p: string, data: Uint8Array | string, overwrite: boolean): Promise<McpWriteResult> {
    const abs = await checkWritable(p, overwrite);
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    try {
      await mkdir(path.dirname(abs), { recursive: true });
      // 덮어쓰기를 허용하지 않을 때는 'wx'로 연다. 확인과 쓰기 사이에 파일이 생겨도 덮어쓰지 않는다
      await writeFile(abs, bytes, { flag: overwrite === true ? 'w' : 'wx' });
    } catch (err) {
      if (errorCode(err) === 'EEXIST') {
        throw new Error(`파일이 이미 있다: ${abs}. 덮어쓰려면 overwrite: true로 다시 부른다`);
      }
      throw new Error(`파일을 쓰지 못했다: ${abs} (${errorText(err)})`);
    }
    return { path: abs, bytes: bytes.byteLength };
  }

  async function readText(p: string): Promise<string> {
    const abs = resolve(p);
    const st = await statOrUndefined(abs);
    if (!st) throw new Error(`파일이 없다: ${abs}`);
    if (st.isDirectory()) throw new Error(`폴더는 읽을 수 없다: ${abs}. 파일 경로를 적는다`);
    if (!st.isFile()) throw new Error(`일반 파일이 아니라 읽을 수 없다: ${abs}`);
    const tooBig = (size: number): Error =>
      new Error(`파일이 너무 크다: ${abs} (${size}바이트, 최대 ${MCP_READ_MAX_BYTES}바이트)`);
    if (st.size > MCP_READ_MAX_BYTES) throw tooBig(st.size);
    let buf: Uint8Array;
    try {
      buf = await readFile(abs);
    } catch (err) {
      throw new Error(`파일을 읽지 못했다: ${abs} (${errorText(err)})`);
    }
    // stat과 읽기 사이에 파일이 커졌을 수 있다
    if (buf.byteLength > MCP_READ_MAX_BYTES) throw tooBig(buf.byteLength);
    // TextDecoder는 앞의 BOM을 떼어 낸다. 편집기가 붙인 BOM 때문에 JSON.parse가 실패하지 않게 한다
    return new TextDecoder('utf-8').decode(buf);
  }

  return Object.freeze({ root, resolve, checkWritable, write, readText });
}

export const mcpFilesApi: McpFilesApi = {
  create(root: string): McpFiles {
    if (typeof root !== 'string' || !path.isAbsolute(root)) {
      throw new Error(`파일 기준 폴더는 절대 경로여야 한다: "${String(root)}"`);
    }
    let real: string;
    try {
      real = realpathSync(root);
    } catch (err) {
      throw new Error(`파일 기준 폴더가 없다: ${root} (${errorText(err)})`);
    }
    if (!statSync(real).isDirectory()) {
      throw new Error(`파일 기준 폴더가 폴더가 아니다: ${real}`);
    }
    return createFiles(real);
  },
};
