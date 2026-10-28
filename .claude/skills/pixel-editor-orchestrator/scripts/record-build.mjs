#!/usr/bin/env node
// 구현 워크플로의 반환값을 빌드 상태 파일에 합친다.
// 사용법(프로젝트 루트에서):
//   node record-build.mjs --result <워크플로 반환값 JSON 파일> --run-id <runId> --at <ISO 시각>
//                         [--status _workspace/02_build_status.json] [--plan _workspace/01_architect_plan.json]
// 워크플로 안에서는 현재 시각을 쓸 수 없으므로 시각은 메인 에이전트가 넘긴다.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const resultPath = opt('--result');
const runId = opt('--run-id', 'unknown');
const at = opt('--at', 'unknown');
const statusPath = opt('--status', '_workspace/02_build_status.json');
const planPath = opt('--plan', '_workspace/01_architect_plan.json');
if (!resultPath || !existsSync(resultPath)) { console.error('사용법: node record-build.mjs --result <파일> --run-id <id> --at <시각>'); process.exit(2); }

const result = JSON.parse(readFileSync(resultPath, 'utf8'));
const plan = existsSync(planPath) ? JSON.parse(readFileSync(planPath, 'utf8')) : null;
const status = existsSync(statusPath) ? JSON.parse(readFileSync(statusPath, 'utf8')) : { items: {}, gates: {}, runs: [] };
status.items ??= {}; status.gates ??= {}; status.runs ??= [];
if (plan) status.plan_revision = plan.plan_revision;
status.updated_at = at;

for (const r of result.items ?? []) {
  const unresolved = (r.verdict?.issues ?? []).filter((i) => i.severity !== 'minor')
    .map((i) => `${i.severity} ${i.file}${i.line ? `:${i.line}` : ''} ${i.problem}`);
  const failedChecks = (r.verdict?.checks ?? []).filter((c) => !c.passed).map((c) => c.criterion);
  // 통과 항목의 minor 지적도 남긴다. "계약 변경 필요" 지적은 다음 설계 개정 때 넘겨야 한다
  const minor = (r.verdict?.issues ?? []).filter((i) => i.severity === 'minor')
    .map((i) => `${i.file}${i.line ? `:${i.line}` : ''} ${i.problem}`);
  status.items[r.id] = {
    status: r.status, wave: r.wave, rounds: r.rounds ?? 0, run_id: runId, at,
    ...(r.reason ? { reason: r.reason } : {}),
    ...(unresolved.length && r.status !== 'pass' ? { unresolved } : {}),
    ...(failedChecks.length && r.status !== 'pass' ? { failed_checks: failedChecks } : {}),
    ...(minor.length ? { minor } : {}),
    ...(r.contract_change_requests?.length ? { contract_change_requests: r.contract_change_requests } : {}),
    ...(r.changed_files?.length ? { changed_files: r.changed_files } : {}),
  };
}
for (const g of result.gates ?? []) {
  status.gates[g.wave_id] = {
    passed: !!g.passed, skipped: !!g.skipped, rounds: g.rounds ?? 0, run_id: runId, at,
    issues: (g.issues ?? []).map((i) => `${i.severity} ${i.file}${i.line ? `:${i.line}` : ''} ${i.problem}`),
  };
}
const tally = (s) => (result.items ?? []).filter((r) => r.status === s).length;
status.runs.push({ run_id: runId, at, stoppedAt: result.stoppedAt ?? null, pass: tally('pass'), fail: tally('fail'), blocked: tally('blocked'), skipped: tally('skipped') });
writeFileSync(statusPath, JSON.stringify(status, null, 2));

// 요약 출력: 계획 전체 기준 남은 항목
const lines = [];
if (plan) {
  for (const w of plan.waves) for (const i of w.items) {
    const s = status.items[i.id]?.status ?? 'todo';
    if (s !== 'pass') lines.push(`${w.id} ${i.id}: ${s}${status.items[i.id]?.reason ? ` (${status.items[i.id].reason})` : ''}`);
  }
}
console.log(`기록: ${statusPath} | 이번 실행 통과 ${tally('pass')}, 불합격 ${tally('fail')}, 계약 대기 ${tally('blocked')}, 건너뜀 ${tally('skipped')}${result.stoppedAt ? ` | ${result.stoppedAt}에서 중단` : ''}`);
console.log(lines.length ? `남은 항목 ${lines.length}개:\n${lines.map((l) => `  ${l}`).join('\n')}` : '남은 항목 없음');
const contractMinor = Object.entries(status.items).flatMap(([id, v]) => (v.minor ?? []).filter((m) => m.includes('계약 변경 필요')).map((m) => `${id}: ${m}`));
if (contractMinor.length) console.log(`다음 설계 개정 때 넘길 계약 지적 ${contractMinor.length}건:\n${contractMinor.map((l) => `  ${l.slice(0, 160)}`).join('\n')}`);
