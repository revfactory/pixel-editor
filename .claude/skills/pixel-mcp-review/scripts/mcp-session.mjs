#!/usr/bin/env node
// MCP 서버 하나를 stdio로 띄우고, 호출 목록을 한 세션 안에서 차례로 실행해 결과를 파일로 남긴다.
// Claude Code가 서버를 띄우는 방식(.mcp.json의 command·args)과 같은 경로로 실행하므로,
// stdout에 프로토콜 외 출력이 섞이거나 시작 명령이 틀리면 여기서 바로 드러난다.
//
// 사용법:
//   node .claude/skills/pixel-mcp-review/scripts/mcp-session.mjs --calls <calls.json> --out <폴더>
//        [--config .mcp.json] [--server pixel-editor] [--cmd "npx tsx src/mcp/server.ts"] [--timeout 30000]
//        [--list-only]
//
// calls.json: 단계 배열. 단계 종류는 세 가지다.
//   { "label": "새 문서", "tool": "doc_new", "args": { "width": 32 }, "expectError": false }
//   { "label": "브라우저 연결 대기", "until": { "tool": "editor_status", "args": {}, "match": "\"live\":\\s*true", "timeoutMs": 20000, "intervalMs": 500 } }
//   { "label": "잠깐 대기", "sleep": 1000 }
// expectError: true면 isError 응답(또는 프로토콜 오류)이 와야 통과다. 오류 문구 검사를 위해 쓴다.
// match는 결과 텍스트와 structuredContent를 JSON으로 이어 붙인 문자열에 대한 정규식이다.
//
// 출력(--out 폴더):
//   tools.json         listTools 결과(도구 이름·설명·입력 스키마). mcp-coverage.mjs --tools 로 넘긴다
//   session.json       단계별 결과(ok, isError, 걸린 시간, 텍스트, structuredContent, 저장한 이미지 경로)
//   images/NN-*.png    image 콘텐츠를 파일로 저장한 것. Read 도구로 열어 보면 Claude가 보는 화면과 같다
//   server-stderr.log  서버 stderr 전체
// 종료 코드: 0 모든 단계가 기대대로, 1 기대와 다른 단계 있음, 2 연결·사용법 오류
import { existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const o = { config: '.mcp.json', timeout: 30000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--calls') o.calls = next();
    else if (a === '--out') o.out = next();
    else if (a === '--config') o.config = next();
    else if (a === '--server') o.server = next();
    else if (a === '--cmd') o.cmd = next();
    else if (a === '--timeout') o.timeout = Number(next());
    else if (a === '--list-only') o.listOnly = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`알 수 없는 인자: ${a}`);
  }
  return o;
}

function usage(msg) {
  if (msg) console.error(msg);
  console.error('사용법: node mcp-session.mjs --calls <calls.json> --out <폴더> [--config .mcp.json] [--server 이름] [--cmd "명령"] [--list-only]');
  process.exit(2);
}

/** cwd부터 위로 올라가며 SDK 패키지 폴더를 찾는다. 스크립트가 .claude 아래에 있어 일반 import로는 찾지 못할 수 있다 */
function findSdk(start) {
  let dir = resolve(start);
  for (;;) {
    const p = join(dir, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json');
    if (existsSync(p)) return dirname(p);
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** 따옴표를 지키며 명령 문자열을 나눈다 */
function splitCommand(cmd) {
  const parts = [];
  let cur = '';
  let quote = null;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (/\s/.test(ch)) {
      if (cur) parts.push(cur), (cur = '');
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

function serverParams(o) {
  if (o.cmd) {
    const [command, ...args] = splitCommand(o.cmd);
    return { name: '(--cmd)', command, args, env: {} };
  }
  if (!existsSync(o.config)) usage(`${o.config}가 없다. --cmd로 시작 명령을 직접 넘기거나 MCP 등록 파일을 먼저 만든다`);
  const cfg = JSON.parse(readFileSync(o.config, 'utf8'));
  const servers = cfg.mcpServers ?? {};
  const names = Object.keys(servers);
  const name = o.server ?? (names.length === 1 ? names[0] : 'pixel-editor');
  const s = servers[name];
  if (!s) usage(`${o.config}에 서버 "${name}"이 없다. 있는 서버: ${names.join(', ') || '(없음)'}`);
  if (s.type && s.type !== 'stdio') usage(`서버 "${name}"의 type이 ${s.type}다. 이 스크립트는 stdio 서버만 띄운다`);
  return { name, command: s.command, args: s.args ?? [], env: s.env ?? {}, cwd: s.cwd };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function textOf(result) {
  return (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}

function safeName(s) {
  return String(s).replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 40);
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    usage(e.message);
  }
  if (o.help) usage();
  if (!o.out) usage('--out이 필요하다');
  if (!o.listOnly && !o.calls) usage('--calls가 필요하다(도구 목록만 받으려면 --list-only)');

  const sdkDir = findSdk(process.cwd());
  if (!sdkDir) usage('@modelcontextprotocol/sdk를 찾지 못했다. 프로젝트 루트에서 npm install을 먼저 실행한다');
  const sdk = (p) => import(pathToFileURL(join(sdkDir, 'dist', 'esm', p)).href);
  const { Client } = await sdk('client/index.js');
  const { StdioClientTransport } = await sdk('client/stdio.js');

  const out = resolve(o.out);
  mkdirSync(join(out, 'images'), { recursive: true });
  const params = serverParams(o);
  const transport = new StdioClientTransport({
    command: params.command,
    args: params.args,
    env: { ...process.env, ...params.env },
    cwd: params.cwd ?? process.cwd(),
    stderr: 'pipe',
  });
  const errLog = createWriteStream(join(out, 'server-stderr.log'));
  transport.stderr?.pipe(errLog);

  const client = new Client({ name: 'pixel-mcp-review', version: '1.0.0' });
  const started = Date.now();
  try {
    await client.connect(transport);
  } catch (e) {
    console.error(`서버 연결 실패: ${e?.message ?? e}`);
    console.error(`시작 명령: ${params.command} ${params.args.join(' ')}`);
    console.error(`stderr: ${join(out, 'server-stderr.log')}`);
    process.exit(2);
  }
  const connectMs = Date.now() - started;
  const info = client.getServerVersion?.() ?? null;
  const instructions = client.getInstructions?.() ?? null;

  const tools = [];
  let cursor;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  const toolsJson = JSON.stringify(tools, null, 2);
  writeFileSync(join(out, 'tools.json'), toolsJson);

  const steps = o.listOnly ? [] : JSON.parse(readFileSync(o.calls, 'utf8'));
  if (!Array.isArray(steps)) usage('calls.json은 배열이어야 한다');

  const records = [];
  let failures = 0;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const label = step.label ?? step.tool ?? (step.sleep ? 'sleep' : 'until');
    const idx = String(i + 1).padStart(2, '0');
    const rec = { step: i + 1, label };
    const t0 = Date.now();

    if (step.sleep) {
      await sleep(step.sleep);
      rec.sleep = step.sleep;
      rec.ok = true;
      records.push(rec);
      continue;
    }

    const call = step.until ?? step;
    rec.tool = call.tool;
    rec.args = call.args ?? {};
    const deadline = Date.now() + (step.until?.timeoutMs ?? 0);
    let result;
    let protocolError = null;
    for (;;) {
      protocolError = null;
      try {
        result = await client.callTool({ name: call.tool, arguments: call.args ?? {} }, undefined, { timeout: o.timeout });
      } catch (e) {
        protocolError = e?.message ?? String(e);
        result = null;
      }
      if (!step.until) break;
      const hay = `${textOf(result)}\n${JSON.stringify(result?.structuredContent ?? null)}`;
      if (!protocolError && new RegExp(step.until.match).test(hay)) break;
      if (Date.now() > deadline) {
        protocolError = protocolError ?? `제한 시간 안에 /${step.until.match}/와 맞는 결과가 오지 않았다`;
        break;
      }
      await sleep(step.until.intervalMs ?? 500);
    }

    rec.ms = Date.now() - t0;
    rec.isError = protocolError ? true : Boolean(result?.isError);
    if (protocolError) rec.protocolError = protocolError;
    const text = textOf(result);
    rec.textLength = text.length;
    rec.text = text.length > 4000 ? `${text.slice(0, 4000)}…(이하 ${text.length - 4000}자 생략)` : text;
    if (result?.structuredContent !== undefined) rec.structuredContent = result.structuredContent;
    const images = (result?.content ?? []).filter((c) => c.type === 'image');
    rec.images = images.map((img, n) => {
      const ext = img.mimeType === 'image/png' ? 'png' : (img.mimeType?.split('/')[1] ?? 'bin');
      const p = join(out, 'images', `${idx}-${safeName(label)}-${n + 1}.${ext}`);
      writeFileSync(p, Buffer.from(img.data, 'base64'));
      return p;
    });
    const otherTypes = (result?.content ?? []).map((c) => c.type).filter((t) => t !== 'text' && t !== 'image');
    if (otherTypes.length) rec.otherContent = otherTypes;

    const expectError = Boolean(step.expectError);
    rec.ok = rec.isError === expectError;
    if (!rec.ok) failures++;
    records.push(rec);
  }

  await client.close().catch(() => {});
  await sleep(100);
  errLog.end();

  const summary = {
    server: params.name,
    command: `${params.command} ${params.args.join(' ')}`,
    serverInfo: info,
    instructionsLength: instructions?.length ?? 0,
    connectMs,
    toolCount: tools.length,
    toolsJsonBytes: Buffer.byteLength(toolsJson),
    approxToolTokens: Math.round(toolsJson.length / 3.5),
    steps: records.length,
    failures,
  };
  writeFileSync(join(out, 'session.json'), JSON.stringify({ summary, instructions, records }, null, 2));

  console.log(JSON.stringify(summary, null, 2));
  for (const r of records) {
    if (r.sleep) continue;
    const mark = r.ok ? 'OK ' : 'NG ';
    const err = r.isError ? ` [오류] ${(r.protocolError ?? r.text ?? '').split('\n')[0].slice(0, 160)}` : '';
    const img = r.images?.length ? ` 이미지 ${r.images.length}개` : '';
    console.log(`${mark}${String(r.step).padStart(2, '0')} ${r.label}${r.tool ? ` (${r.tool}, ${r.ms}ms)` : ''}${img}${err}`);
  }
  console.log(`결과 파일: ${join(out, 'session.json')}`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e?.stack ?? String(e));
  process.exit(2);
});
