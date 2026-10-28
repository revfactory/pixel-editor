#!/usr/bin/env node
// 작업 계획과 빌드 상태를 비교해 구현 워크플로에 넘길 args를 만든다.
// 사용법(프로젝트 루트에서):
//   node pending-waves.mjs [--plan _workspace/01_architect_plan.json] [--status _workspace/02_build_status.json]
//                          [--only id1,id2] [--include-passed] [--max-fix 2] [--max-gate-fix 1]
//                          [--fallback-agents] [--full] [--out _workspace/02_workflow_args.json]
// --full: 항목 전체 정의를 args에 넣는다. 기본은 id·title·owns·depends_on만 넣는다.
// --fallback-agents: 사용자 정의 에이전트 유형이 아직 등록되지 않은 세션에서 general-purpose로 대신 실행한다.
// 기본 동작: 통과(pass)하지 않은 항목만 웨이브 순서대로 모은다.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const planPath = opt('--plan', '_workspace/01_architect_plan.json');
const statusPath = opt('--status', '_workspace/02_build_status.json');
const only = opt('--only') ? new Set(opt('--only').split(',').map((s) => s.trim()).filter(Boolean)) : null;
const includePassed = argv.includes('--include-passed');
const outPath = opt('--out');

if (!existsSync(planPath)) { console.error(`작업 계획이 없다: ${planPath}`); process.exit(2); }
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const status = existsSync(statusPath) ? JSON.parse(readFileSync(statusPath, 'utf8')) : { items: {} };
const st = (id) => status.items?.[id]?.status ?? 'todo';

const allIds = new Set(plan.waves.flatMap((w) => w.items.map((i) => i.id)));
if (only) for (const id of only) if (!allIds.has(id)) { console.error(`계획에 없는 항목: ${id}`); process.exit(2); }

const waves = [];
const picked = new Set();
for (const w of plan.waves) {
  const items = w.items.filter((i) => (only ? only.has(i.id) : true) && (includePassed || st(i.id) !== 'pass'));
  if (items.length) {
    // 워크플로 인자를 작게 유지한다. 에이전트는 계획 파일에서 전체 정의를 읽는다(--full이면 전체를 넣는다)
    const slim = argv.includes('--full') ? items : items.map((i) => ({ id: i.id, title: i.title, owns: i.owns, depends_on: i.depends_on ?? [] }));
    waves.push({ id: w.id, title: w.title, items: slim });
    items.forEach((i) => picked.add(i.id));
  }
}

// 의존 항목이 이전에 통과하지도 않았고 이번 실행에도 없으면 알린다
const warnings = [];
for (const w of waves) for (const i of w.items) for (const d of i.depends_on ?? []) {
  if (st(d) !== 'pass' && !picked.has(d)) warnings.push(`${i.id}: 의존 항목 ${d}(상태 ${st(d)})가 통과하지 않았고 이번 실행에도 없다`);
}

const args = {
  planPath,
  planRevision: plan.plan_revision,
  maxFixRounds: Number(opt('--max-fix', 2)),
  maxGateFixRounds: Number(opt('--max-gate-fix', 1)),
  fallbackAgentTypes: argv.includes('--fallback-agents'),
  waves,
};
const counts = waves.map((w) => `${w.id}:${w.items.length}`).join(' ');
console.error(`계획 개정 ${plan.plan_revision} | 실행할 항목 ${picked.size}개 (${counts || '없음'})`);
for (const w of warnings) console.error(`경고: ${w}`);
const json = JSON.stringify(args, null, 2);
if (outPath) { writeFileSync(outPath, json); console.error(`저장: ${outPath}`); } else console.log(json);
process.exit(picked.size ? 0 : 3);
