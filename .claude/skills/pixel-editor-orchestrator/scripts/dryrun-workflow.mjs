#!/usr/bin/env node
// 구현 워크플로 스크립트를 가짜 에이전트로 실행해 제어 흐름을 검사한다. 토큰을 쓰지 않는다.
// 사용법(프로젝트 루트에서): node dryrun-workflow.mjs [.claude/workflows/pixel-editor-build.js] [--verbose]
// 워크플로 스크립트를 고친 뒤(harness:evolve 등) 반드시 다시 실행한다.
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const wfPath = argv.find((a) => !a.startsWith('--')) ?? '.claude/workflows/pixel-editor-build.js';
const verbose = argv.includes('--verbose');
const src = readFileSync(wfPath, 'utf8');
const failures = [];
const check = (name, cond, detail = '') => { if (!cond) failures.push(`${name}${detail ? `: ${detail}` : ''}`); };

// ── 정적 검사 ──────────────────────────────────────────────
const metaMatch = src.match(/^export const meta = \{([\s\S]*?)^\}/m);
check('정적: meta 블록', !!metaMatch, 'export const meta = { ... } 를 찾지 못했다');
const metaText = metaMatch?.[1] ?? '';
check('정적: meta 리터럴', !/\$\{|\.\.\.|\b[A-Za-z_]\w*\s*\(/.test(metaText), 'meta에 보간, 스프레드, 함수 호출이 있다');
const body = src.replace(/^export const meta = \{[\s\S]*?^\}/m, '');
check('정적: 금지 API', !/Date\.now\(|Math\.random\(|new Date\(\s*\)/.test(body), 'Date.now/Math.random/new Date()는 재개를 깨뜨린다');
check('정적: TypeScript 문법', !/^\s*(interface|type)\s+\w+\s*=?/m.test(body), 'TypeScript 선언이 있다');
const metaPhases = [...metaText.matchAll(/title:\s*'([^']+)'/g)].map((m) => m[1]);
const usedPhases = new Set([...body.matchAll(/phase\('([^']+)'\)/g), ...body.matchAll(/phase:\s*'([^']+)'/g)].map((m) => m[1]));
for (const p of usedPhases) check('정적: phase 제목', metaPhases.includes(p), `'${p}'가 meta.phases에 없다`);

// ── 가짜 런타임 ────────────────────────────────────────────
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const runnable = src.replace(/^export const meta =/m, 'const meta =');
const workflowFn = new AsyncFunction('agent', 'pipeline', 'parallel', 'phase', 'log', 'args', 'budget', runnable);

const ITEMS = {
  a: { id: 'a', title: 'A', owns: ['src/a.ts'], depends_on: [] },
  b: { id: 'b', title: 'B', owns: ['src/b.ts'], depends_on: [] },
  c: { id: 'c', title: 'C', owns: ['src/c.ts'], depends_on: ['a'] },
  d: { id: 'd', title: 'D', owns: ['src/d.ts'], depends_on: ['b'] },
  e: { id: 'e', title: 'E', owns: ['src/e.ts'], depends_on: ['c', 'd'] },
};
const ARGS = {
  planPath: '_workspace/01_architect_plan.json',
  maxFixRounds: 2,
  maxGateFixRounds: 1,
  waves: [
    { id: 'W1', title: '1', items: [ITEMS.a, ITEMS.b] },
    { id: 'W2', title: '2', items: [ITEMS.c, ITEMS.d] },
    { id: 'W3', title: '3', items: [ITEMS.e] },
  ],
};

const impl = (id, extra = {}) => ({ item_id: id, status: 'done', changed_files: [`src/${id}.ts`], self_check: { passed: true, output_tail: 'ok' }, contract_change_requests: [], summary: 'ok', ...extra });
const pass = (id) => ({ item_id: id, verdict: 'pass', checks: [{ criterion: 'x', passed: true, evidence: 'test' }], issues: [] });
const fail = (id, severity = 'blocker') => ({ item_id: id, verdict: 'fail', checks: [{ criterion: 'x', passed: false, evidence: 'no' }], issues: [{ severity, file: `src/${id}.ts`, problem: 'p', fix_hint: 'h' }] });
const gate = (w, ok) => ({ wave_id: w, passed: ok, typecheck_ok: ok, tests_ok: true, build_ok: ok, issues: ok ? [] : [{ severity: 'blocker', file: 'src/x.ts', problem: 'TS', fix_hint: 'h' }] });

// 시나리오: respond(kind, key, round)가 null이 아닌 값을 주면 그 값을 쓰고, undefined면 기본 응답(통과)을 쓴다
const scenarios = [
  {
    name: '정상 흐름',
    respond: () => undefined,
    expect: (r, calls) => {
      check('정상: 모두 통과', r.items.every((i) => i.status === 'pass'), JSON.stringify(r.items.map((i) => [i.id, i.status])));
      check('정상: 게이트 3회 통과', r.gates.length === 3 && r.gates.every((g) => g.passed));
      check('정상: 수정 호출 없음', !calls.some((c) => c.kind.startsWith('수정')));
      check('정상: 구현·검증 각 5회', calls.filter((c) => c.kind === '구현').length === 5 && calls.filter((c) => c.kind === '검증').length === 5);
      check('정상: 중단 없음', r.stoppedAt === null);
    },
  },
  {
    name: '수정 1회 후 통과',
    respond: (kind, key, round) => (kind === '검증' && key === 'b' && round === 0 ? fail('b', 'major') : undefined),
    expect: (r, calls) => {
      const b = r.items.find((i) => i.id === 'b');
      check('수정: b 통과', b?.status === 'pass' && b.rounds === 1, JSON.stringify(b));
      check('수정: b 수정 1회', calls.filter((c) => c.kind === '수정' && c.key === 'b').length === 1);
      check('수정: 수정 프롬프트에 검증 결과 포함', calls.find((c) => c.kind === '수정')?.prompt.includes('"verdict": "fail"'));
    },
  },
  {
    name: '끝내 불합격하면 의존 항목 건너뜀',
    respond: (kind, key) => (kind === '검증' && key === 'a' ? fail('a') : undefined),
    expect: (r, calls) => {
      const st = Object.fromEntries(r.items.map((i) => [i.id, i.status]));
      check('불합격: a fail, c·e skipped, b·d pass', st.a === 'fail' && st.c === 'skipped' && st.e === 'skipped' && st.b === 'pass' && st.d === 'pass', JSON.stringify(st));
      check('불합격: a 수정 2회(최대)', calls.filter((c) => c.kind === '수정' && c.key === 'a').length === 2);
      check('불합격: c 구현 호출 없음', !calls.some((c) => c.kind === '구현' && c.key === 'c'));
    },
  },
  {
    name: '계약 변경 요청',
    respond: (kind, key) => (kind === '구현' && key === 'b' ? impl('b', { status: 'blocked', changed_files: [], contract_change_requests: [{ file: 'src/core/types.ts', change: 'add X', reason: 'r' }] }) : undefined),
    expect: (r) => {
      const st = Object.fromEntries(r.items.map((i) => [i.id, i.status]));
      check('계약: b blocked, d·e skipped', st.b === 'blocked' && st.d === 'skipped' && st.e === 'skipped', JSON.stringify(st));
      check('계약: contractRequests에 b', r.contractRequests.length === 1 && r.contractRequests[0].item_id === 'b');
    },
  },
  {
    name: '통합 검사 실패로 중단',
    respond: (kind, key) => (kind === '게이트' && key === 'W1' ? gate('W1', false) : undefined),
    expect: (r, calls) => {
      check('게이트: W1에서 중단', r.stoppedAt === 'W1');
      check('게이트: 게이트 수정 1회', calls.filter((c) => c.kind === '게이트수정').length === 1);
      const st = Object.fromEntries(r.items.map((i) => [i.id, i.status]));
      check('게이트: c·d·e skipped', st.c === 'skipped' && st.d === 'skipped' && st.e === 'skipped', JSON.stringify(st));
      check('게이트: W2 이후 구현 호출 없음', !calls.some((c) => c.kind === '구현' && ['c', 'd', 'e'].includes(c.key)));
    },
  },
  {
    name: '에이전트가 null 반환',
    respond: (kind, key) => (kind === '구현' && key === 'a' ? null : undefined),
    expect: (r) => {
      const st = Object.fromEntries(r.items.map((i) => [i.id, i.status]));
      check('null: a fail, c·e skipped', st.a === 'fail' && st.c === 'skipped' && st.e === 'skipped', JSON.stringify(st));
      check('null: 항목 5개 모두 기록', r.items.length === 5);
    },
  },
  {
    name: 'pass 판정이지만 major 지적',
    respond: (kind, key, round) => (kind === '검증' && key === 'a' && round === 0 ? { ...pass('a'), issues: [{ severity: 'major', file: 'src/a.ts', problem: 'p', fix_hint: 'h' }] } : undefined),
    expect: (r, calls) => {
      check('major: a 수정 1회 후 통과', calls.filter((c) => c.kind === '수정' && c.key === 'a').length === 1 && r.items.find((i) => i.id === 'a')?.status === 'pass');
    },
  },
  {
    name: 'minor 지적만 있으면 통과',
    respond: (kind, key) => (kind === '검증' && key === 'b' ? { ...pass('b'), issues: [{ severity: 'minor', file: 'src/b.ts', problem: 'p', fix_hint: 'h' }] } : undefined),
    expect: (r, calls) => {
      check('minor: b 수정 없이 통과', !calls.some((c) => c.kind === '수정' && c.key === 'b') && r.items.find((i) => i.id === 'b')?.status === 'pass');
    },
  },
  {
    name: '대체 에이전트 유형(새 세션 전)',
    args: { ...ARGS, fallbackAgentTypes: true },
    respond: () => undefined,
    expect: (r) => { check('대체: 모두 통과', r.items.length === 5 && r.items.every((i) => i.status === 'pass')); },
  },
  {
    name: '빈 입력',
    args: { waves: [] },
    respond: () => undefined,
    expect: (r) => { check('빈 입력: error 반환', typeof r.error === 'string'); },
  },
];

async function runScenario(sc) {
  const calls = [];
  const exceptions = [];
  const fallback = (sc.args ?? ARGS).fallbackAgentTypes === true;
  const agent = async (prompt, opts = {}) => {
    const m = (opts.label ?? '').match(/^([^:]+):([^#]+)(?:#(\d+))?$/);
    if (!m) throw new Error(`라벨 형식 오류: ${opts.label}`);
    const [, kind, key, r] = m;
    const round = Number(r ?? 0);
    calls.push({ kind, key, round, prompt, opts });
    if (!opts.schema) exceptions.push(`${opts.label}: schema 없음`);
    const role = { 구현: 'editor-engineer', 수정: 'editor-engineer', 게이트수정: 'editor-engineer', 검증: 'qa-inspector', 게이트: 'qa-inspector' }[kind];
    if (fallback) {
      if (opts.agentType !== 'general-purpose' || opts.model !== 'opus') exceptions.push(`${opts.label}: 대체 실행인데 agentType ${opts.agentType}, model ${opts.model}`);
      if (!prompt.startsWith(`먼저 .claude/agents/${role}.md`)) exceptions.push(`${opts.label}: 대체 실행 프롬프트가 ${role} 정의 읽기로 시작하지 않는다`);
    } else if (opts.agentType !== role) exceptions.push(`${opts.label}: agentType ${opts.agentType}, 기대 ${role}`);
    if (['구현', '수정', '검증'].includes(kind) && !prompt.includes(key)) exceptions.push(`${opts.label}: 프롬프트에 항목 id가 없다`);
    const custom = sc.respond(kind, key, round);
    if (custom !== undefined) return custom;
    if (kind === '구현' || kind === '수정') return impl(key);
    if (kind === '게이트수정') return impl(key);
    if (kind === '검증') return pass(key);
    if (kind === '게이트') return gate(key, true);
    throw new Error(`알 수 없는 라벨 ${kind}`);
  };
  const pipeline = (items, ...stages) => Promise.all(items.map(async (item, idx) => {
    let prev = item;
    for (const stage of stages) {
      try { prev = await stage(prev, item, idx); } catch (e) { exceptions.push(`단계 예외: ${e.message}`); return null; }
    }
    return prev;
  }));
  const parallel = (thunks) => Promise.all(thunks.map((t) => t().catch((e) => { exceptions.push(`병렬 예외: ${e.message}`); return null; })));
  const logs = [];
  const result = await workflowFn(agent, pipeline, parallel, () => {}, (m) => logs.push(m), sc.args ?? structuredClone(ARGS), { total: null, spent: () => 0, remaining: () => Infinity });
  for (const e of exceptions) failures.push(`${sc.name}: ${e}`);
  sc.expect(result, calls);
  if (verbose) console.log(`-- ${sc.name}\n${logs.map((l) => `   ${l}`).join('\n')}`);
  return calls.length;
}

let total = 0;
for (const sc of scenarios) {
  try { total += await runScenario(sc); } catch (e) { failures.push(`${sc.name}: 실행 예외 ${e.stack}`); }
}
console.log(`시나리오 ${scenarios.length}개, 가짜 에이전트 호출 ${total}회`);
if (failures.length) { for (const f of failures) console.log(`실패: ${f}`); console.log(`결과: 실패 ${failures.length}건`); process.exit(1); }
console.log('결과: 모두 통과');
