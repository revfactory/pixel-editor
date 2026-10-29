#!/usr/bin/env node
// 에디터 기능이 MCP 도구로 빠짐없이 노출됐는지 센다.
// 기준은 계약 파일 두 곳이다: 액션 유니언(*Action 타입의 type 값)과 디버그 훅 인터페이스(PxeDebugApi 메서드).
// MCP 계약 파일의 커버리지 표(MCP_ACTION_COVERAGE, MCP_HOOK_COVERAGE)가 각 항목을 도구 이름 또는 제외 사유로 잇는다.
// --tools로 mcp-session.mjs가 만든 tools.json을 주면 표가 가리키는 도구가 서버에 실제로 있는지와
// 도구 정의의 기본 품질(설명 길이, 입력 스키마 최상위 형식, 매개변수 설명)도 함께 검사한다.
//
// 사용법:
//   node .claude/skills/pixel-mcp-review/scripts/mcp-coverage.mjs [--tools <tools.json>] [--json]
//        [--contract src/mcp/types.ts] [--actions src/core/types.ts] [--hook src/debug/types.ts]
// 종료 코드: 0 문제 없음, 1 오류 있음(빠진 항목, 없는 도구, 잘못된 스키마), 2 파일·형식 오류
import { existsSync, readFileSync } from 'node:fs';

function parseArgs(argv) {
  const o = { contract: 'src/mcp/types.ts', actions: 'src/core/types.ts', hook: 'src/debug/types.ts' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tools') o.tools = argv[++i];
    else if (a === '--contract') o.contract = argv[++i];
    else if (a === '--actions') o.actions = argv[++i];
    else if (a === '--hook') o.hook = argv[++i];
    else if (a === '--json') o.json = true;
    else {
      console.error(`알 수 없는 인자: ${a}`);
      process.exit(2);
    }
  }
  return o;
}

function read(path, what) {
  if (!existsSync(path)) {
    console.error(`${what} 파일이 없다: ${path}`);
    process.exit(2);
  }
  return readFileSync(path, 'utf8');
}

/** 주석을 지운다. 문자열 안의 // 는 드물어 무시한다 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
}

/** `export type XxxAction =` 로 시작하는 유니언마다 type 값을 모은다 */
function actionTypes(src) {
  const clean = stripComments(src);
  const result = new Map();
  const re = /export\s+type\s+(\w*Action)\s*=([\s\S]*?);\s*\n/g;
  let m;
  while ((m = re.exec(clean))) {
    const body = m[2];
    const types = [...body.matchAll(/type\s*:\s*'([^']+)'/g)].map((x) => x[1]);
    if (types.length) result.set(m[1], types);
  }
  return result;
}

/** `{` 다음부터 짝이 맞는 `}`까지 */
function blockAfter(src, index) {
  const start = src.indexOf('{', index);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start + 1, i);
  }
  return null;
}

function hookMethods(src) {
  const clean = stripComments(src);
  const at = clean.search(/export\s+interface\s+PxeDebugApi\b/);
  if (at < 0) return null;
  const body = blockAfter(clean, at);
  if (!body) return null;
  const names = new Set();
  let depth = 0;
  for (const line of body.split('\n')) {
    if (depth === 0) {
      const mm = line.match(/^\s*(?:readonly\s+)?(\w+)\s*[(<:?]/);
      if (mm && mm[1] !== 'version') names.add(mm[1]);
    }
    for (const ch of line) {
      if (ch === '{' || ch === '(') depth++;
      else if (ch === '}' || ch === ')') depth--;
    }
  }
  return [...names];
}

/** 계약 파일의 커버리지 표 하나를 읽는다. 항목 형식: 'key': { tool: 'name' } 또는 key: { excluded: '이유' } */
function coverageTable(src, constName) {
  const clean = stripComments(src);
  const at = clean.search(new RegExp(`export\\s+const\\s+${constName}\\b`));
  if (at < 0) return null;
  const eq = clean.indexOf('=', at);
  const body = blockAfter(clean, eq);
  if (body === null) return null;
  const table = new Map();
  const re = /['"]?([\w.]+)['"]?\s*:\s*\{\s*(tool|excluded)\s*:\s*(['"`])((?:(?!\3)[\s\S])*)\3/g;
  let m;
  while ((m = re.exec(body))) table.set(m[1], { kind: m[2], value: m[4] });
  return table;
}

function checkTools(tools) {
  const issues = [];
  for (const t of tools) {
    const where = `도구 ${t.name}`;
    const desc = (t.description ?? '').trim();
    if (desc.length < 30) issues.push({ level: 'warn', where, msg: `설명이 ${desc.length}자다. 무엇을 하고 무엇을 돌려주는지, 단위·좌표 기준을 적는다` });
    const schema = t.inputSchema ?? {};
    if (schema.type !== 'object') {
      issues.push({ level: 'error', where, msg: `inputSchema 최상위 type이 "${schema.type ?? '(없음)'}"다. object여야 한다(최상위 anyOf·oneOf 금지)` });
      continue;
    }
    for (const [prop, def] of Object.entries(schema.properties ?? {})) {
      if (!def || typeof def !== 'object') continue;
      if (!def.description && !def.enum && !def.const) issues.push({ level: 'warn', where: `${where}.${prop}`, msg: '매개변수 설명이 없다' });
    }
  }
  const names = tools.map((t) => t.name);
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  for (const n of new Set(dup)) issues.push({ level: 'error', where: `도구 ${n}`, msg: '같은 이름의 도구가 두 번 있다' });
  for (const n of names) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(n)) issues.push({ level: 'error', where: `도구 ${n}`, msg: '이름은 영문·숫자·_·- 1~64자여야 한다' });
  }
  return issues;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const actionsByUnion = actionTypes(read(o.actions, '액션 계약'));
  const allActions = [...new Set([...actionsByUnion.values()].flat())];
  const methods = hookMethods(read(o.hook, '디버그 훅 계약'));
  const contractSrc = read(o.contract, 'MCP 계약');
  const actionTable = coverageTable(contractSrc, 'MCP_ACTION_COVERAGE');
  const hookTable = coverageTable(contractSrc, 'MCP_HOOK_COVERAGE');

  const issues = [];
  if (!allActions.length) issues.push({ level: 'error', where: o.actions, msg: '*Action 유니언에서 type 값을 하나도 찾지 못했다' });
  if (!methods) issues.push({ level: 'error', where: o.hook, msg: 'PxeDebugApi 인터페이스를 찾지 못했다' });
  if (!actionTable) issues.push({ level: 'error', where: o.contract, msg: 'MCP_ACTION_COVERAGE 상수를 찾지 못했다' });
  if (!hookTable) issues.push({ level: 'error', where: o.contract, msg: 'MCP_HOOK_COVERAGE 상수를 찾지 못했다' });

  const tools = o.tools ? JSON.parse(read(o.tools, '도구 목록')) : null;
  const toolNames = tools ? new Set(tools.map((t) => t.name)) : null;
  const referenced = new Set();

  function compare(kind, expected, table) {
    const rows = [];
    if (!expected || !table) return rows;
    for (const key of expected) {
      const e = table.get(key);
      if (!e) {
        issues.push({ level: 'error', where: `${kind} ${key}`, msg: '커버리지 표에 없다' });
        rows.push({ key, status: 'missing' });
        continue;
      }
      if (e.kind === 'excluded') {
        if (e.value.trim().length < 8) issues.push({ level: 'error', where: `${kind} ${key}`, msg: '제외 사유가 비었거나 너무 짧다' });
        rows.push({ key, status: 'excluded', reason: e.value });
        continue;
      }
      referenced.add(e.value);
      if (toolNames && !toolNames.has(e.value)) {
        issues.push({ level: 'error', where: `${kind} ${key}`, msg: `표가 가리키는 도구 ${e.value}가 서버 도구 목록에 없다` });
        rows.push({ key, status: 'tool-missing', tool: e.value });
      } else rows.push({ key, status: 'covered', tool: e.value });
    }
    for (const key of table.keys()) {
      if (!expected.includes(key)) issues.push({ level: 'error', where: `${kind} ${key}`, msg: '계약에 없는 키가 커버리지 표에 있다(이름이 바뀌었거나 지워진 항목)' });
    }
    return rows;
  }

  const actionRows = compare('액션', allActions, actionTable);
  const hookRows = compare('훅', methods ?? [], hookTable);
  if (tools) issues.push(...checkTools(tools));
  const unreferenced = tools ? tools.map((t) => t.name).filter((n) => !referenced.has(n)) : [];

  const count = (rows, s) => rows.filter((r) => r.status === s).length;
  const summary = {
    actions: { total: actionRows.length, covered: count(actionRows, 'covered'), excluded: count(actionRows, 'excluded'), missing: count(actionRows, 'missing') + count(actionRows, 'tool-missing') },
    hook: { total: hookRows.length, covered: count(hookRows, 'covered'), excluded: count(hookRows, 'excluded'), missing: count(hookRows, 'missing') + count(hookRows, 'tool-missing') },
    tools: tools ? { total: tools.length, unreferenced } : null,
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warn').length,
  };

  if (o.json) {
    console.log(JSON.stringify({ summary, actionRows, hookRows, issues }, null, 2));
  } else {
    const pct = (s) => (s.total ? `${Math.round((s.covered / s.total) * 100)}%` : '-');
    console.log(`액션 ${summary.actions.total}개: 도구 ${summary.actions.covered}, 제외 ${summary.actions.excluded}, 누락 ${summary.actions.missing} (도구 연결 ${pct(summary.actions)})`);
    console.log(`훅 함수 ${summary.hook.total}개: 도구 ${summary.hook.covered}, 제외 ${summary.hook.excluded}, 누락 ${summary.hook.missing} (도구 연결 ${pct(summary.hook)})`);
    if (tools) console.log(`서버 도구 ${tools.length}개, 표에서 가리키지 않는 도구 ${unreferenced.length}개${unreferenced.length ? `: ${unreferenced.join(', ')}` : ''}`);
    const excluded = [...actionRows, ...hookRows].filter((r) => r.status === 'excluded');
    if (excluded.length) {
      console.log('\n제외 항목(사유가 pixel-mcp 스킬의 제외 기준에 맞는지 확인한다):');
      for (const r of excluded) console.log(`  - ${r.key}: ${r.reason}`);
    }
    if (issues.length) {
      console.log('\n문제:');
      for (const i of issues) console.log(`  [${i.level === 'error' ? '오류' : '경고'}] ${i.where}: ${i.msg}`);
    }
    console.log(`\n오류 ${summary.errors}건, 경고 ${summary.warnings}건`);
  }
  process.exit(summary.errors ? 1 : 0);
}

main();
