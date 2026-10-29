// mcp-files 변이 검사: src/mcp/files.ts 복사본에 변이를 넣고 src/mcp/files.test.ts 복사본을 돌려 실패하는지 본다.
// 소스 파일은 건드리지 않는다. 결과만 출력한다.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const proj = path.resolve(here, '../../..');
const src = readFileSync(path.join(proj, 'src/mcp/files.ts'), 'utf8').replace("from './types'", "from '../../../../src/mcp/types'").replace("from './types'", "from '../../../../src/mcp/types'");
const test = readFileSync(path.join(proj, 'src/mcp/files.test.ts'), 'utf8')
  .replace("new URL('../../', import.meta.url)", "new URL('../../../../', import.meta.url)")
  .replace("from './types'", "from '../../../../src/mcp/types'");

const mutants = {
  M1_no_realpath_check: [["if (!isInside(root, real)) {", "if (false && !isInside(root, real)) {"]],
  M2_exists_not_lstat: [["lstatSync(cur);\n      return cur;", "statSync(cur);\n      return cur;"]],
  M3_no_overwrite_check: [["if (overwrite !== true) {\n        throw new Error(`파일이 이미 있다", "if (false) {\n        throw new Error(`파일이 이미 있다"], ["flag: overwrite === true ? 'w' : 'wx'", "flag: 'w'"]],
  M4_startsWith_dotdot: [["return rel !== '..' && !rel.startsWith(`..${path.sep}`);", "return !rel.startsWith('..');"]],
  M5_no_mkdir: [["await mkdir(path.dirname(abs), { recursive: true });", ""]],
  M6_checkWritable_mkdir: [["    return abs;\n  }\n\n  async function write", "    await mkdir(path.dirname(abs), { recursive: true });\n    return abs;\n  }\n\n  async function write"]],
  M7_no_dir_check_write: [["if (st.isDirectory()) {\n        throw new Error(`폴더에는", "if (false) {\n        throw new Error(`폴더에는"]],
  M8_missing_msg_no_abs: [["if (!st) throw new Error(`파일이 없다: ${abs}`);", "if (!st) throw new Error(`파일이 없다: ${p}`);"]],
  M9_bytes_char_length: [["return { path: abs, bytes: bytes.byteLength };", "return { path: abs, bytes: typeof data === 'string' ? data.length : bytes.byteLength };"]],
  M10_no_size_check: [["if (st.size > MCP_READ_MAX_BYTES) throw tooBig(st.size);", ""], ["if (buf.byteLength > MCP_READ_MAX_BYTES) throw tooBig(buf.byteLength);", ""]],
  M11_root_not_real: [["return createFiles(real);", "return createFiles(root);"]],
  M12_no_empty_check: [["p.trim() === ''", "false"]],
};

const dir = path.join(here, 'work');
for (const [name, edits] of Object.entries(mutants)) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let m = src;
  for (const [a, b] of edits) {
    if (!m.includes(a)) { console.log(`${name}: 변이 위치를 찾지 못함 -> ${a.slice(0, 40)}`); }
    m = m.replace(a, b);
  }
  writeFileSync(path.join(dir, 'files.ts'), m);
  writeFileSync(path.join(dir, 'files.mut.test.ts'), test);
  let out = '';
  let failed = false;
  try {
    out = execFileSync('npx', ['vitest', 'run', path.relative(proj, path.join(dir, 'files.mut.test.ts'))], { cwd: proj, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    failed = true;
    out = String(e.stdout) + String(e.stderr);
  }
  const line = out.split('\n').find((l) => l.includes('Tests ')) ?? '';
  console.log(`${name}: ${failed ? '검출(테스트 실패)' : '미검출(테스트 통과)'} | ${line.trim()}`);
}
rmSync(dir, { recursive: true, force: true });
