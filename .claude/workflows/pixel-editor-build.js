export const meta = {
  name: 'pixel-editor-build',
  description: '픽셀 에디터 작업 계획의 항목을 웨이브 순서로 구현하고, 항목마다 검증·수정을 반복한 뒤 웨이브 통합 검사를 통과시킨다',
  whenToUse: 'pixel-editor-orchestrator 스킬의 2단계(구현)에서 pending-waves.mjs가 만든 args로 호출한다',
  phases: [
    { title: '구현', detail: '웨이브 안의 작업 항목을 editor-engineer가 동시에 구현한다' },
    { title: '검증', detail: 'qa-inspector가 항목마다 수용 기준과 계약을 대조한다' },
    { title: '수정', detail: '불합격 항목을 정해진 횟수까지 고치고 다시 검증한다' },
    { title: '통합 검사', detail: '웨이브가 끝날 때마다 타입 검사·전체 테스트·빌드를 실행한다' },
  ],
}

// ── 반환 스키마 ──────────────────────────────────────────────
const ISSUE_PROPS = {
  severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
  file: { type: 'string' },
  line: { type: 'integer' },
  problem: { type: 'string' },
  fix_hint: { type: 'string' },
}
const IMPL = {
  type: 'object',
  required: ['item_id', 'status', 'changed_files', 'self_check', 'summary'],
  properties: {
    item_id: { type: 'string' },
    status: { type: 'string', enum: ['done', 'blocked'] },
    changed_files: { type: 'array', items: { type: 'string' } },
    self_check: {
      type: 'object',
      required: ['passed', 'output_tail'],
      properties: { passed: { type: 'boolean' }, output_tail: { type: 'string' } },
    },
    contract_change_requests: {
      type: 'array',
      items: {
        type: 'object',
        required: ['file', 'change', 'reason'],
        properties: { file: { type: 'string' }, change: { type: 'string' }, reason: { type: 'string' } },
      },
    },
    summary: { type: 'string' },
  },
}
const VERDICT = {
  type: 'object',
  required: ['item_id', 'verdict', 'checks', 'issues'],
  properties: {
    item_id: { type: 'string' },
    verdict: { type: 'string', enum: ['pass', 'fail'] },
    checks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['criterion', 'passed', 'evidence'],
        properties: { criterion: { type: 'string' }, passed: { type: 'boolean' }, evidence: { type: 'string' } },
      },
    },
    issues: {
      type: 'array',
      items: { type: 'object', required: ['severity', 'file', 'problem', 'fix_hint'], properties: ISSUE_PROPS },
    },
  },
}
const GATE = {
  type: 'object',
  required: ['wave_id', 'passed', 'typecheck_ok', 'tests_ok', 'build_ok', 'issues'],
  properties: {
    wave_id: { type: 'string' },
    passed: { type: 'boolean' },
    typecheck_ok: { type: 'boolean' },
    tests_ok: { type: 'boolean' },
    build_ok: { type: 'boolean' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'file', 'problem', 'fix_hint'],
        properties: { ...ISSUE_PROPS, item_id: { type: 'string' } },
      },
    },
  },
}

// ── 입력 ────────────────────────────────────────────────────
const waves = Array.isArray(args?.waves) ? args.waves : []
const planPath = args?.planPath ?? '_workspace/01_architect_plan.json'
const maxFix = Number.isInteger(args?.maxFixRounds) ? args.maxFixRounds : 2
const maxGateFix = Number.isInteger(args?.maxGateFixRounds) ? args.maxGateFixRounds : 1
if (!waves.length) {
  return { error: '구현할 작업 항목이 없다. pending-waves.mjs 출력의 waves를 확인하라.', items: [], gates: [], stoppedAt: null }
}

// .claude/agents에 정의를 만든 세션에서는 사용자 정의 유형이 아직 등록되지 않는다.
// 그때는 general-purpose에 정의 파일과 사전 로딩 스킬을 먼저 읽게 해 같은 역할로 실행한다.
const useFallback = args?.fallbackAgentTypes === true
const AGENT_PROFILE = {
  'editor-engineer': { model: 'opus', skills: ['editor-build', 'pixel-art-domain'] },
  'qa-inspector': { model: 'opus', skills: ['editor-qa', 'pixel-art-domain'] },
}
const runAs = (type, prompt, opts) => {
  if (!useFallback) return agent(prompt, { ...opts, agentType: type })
  const p = AGENT_PROFILE[type]
  const pre = `먼저 .claude/agents/${type}.md 를 읽고 그 역할 정의대로 일하라. 사전 로딩 스킬 ${p.skills.map(s => `.claude/skills/${s}/SKILL.md`).join(', ')} 도 먼저 읽는다.\n\n`
  return agent(pre + prompt, { ...opts, agentType: 'general-purpose', model: p.model })
}

// 검증 결과가 통과인지: verdict가 pass이고 blocker·major 지적이 없어야 한다
const passed = v => !!v && v.verdict === 'pass' && !(v.issues ?? []).some(i => i.severity !== 'minor')
const show = o => JSON.stringify(o, null, 2)
// args에는 항목의 id·title·owns·depends_on만 들어온다. 전체 정의(spec·acceptance·tests·reads)는 계획 파일에서 읽게 한다
const itemRef = item => `- 항목 전체 정의(spec, acceptance, tests, reads): ${planPath} 의 waves[].items[] 중 id가 "${item.id}"인 항목. 먼저 읽어라.
- 항목 요약:
${show(item)}`

// ── 프롬프트 ────────────────────────────────────────────────
const implPrompt = item => `작업 항목 ${item.id}(${item.title})를 구현하라.
- 지침: .claude/skills/editor-build/SKILL.md 의 '구현 모드'
- 작업 계획: ${planPath} (계약 파일, 명세, 아키텍처 문서 경로가 들어 있다)
${itemRef(item)}
- owns 밖의 파일과 계약 파일은 고치지 않는다. 계약 변경이 꼭 필요하면 status를 blocked로 하고 contract_change_requests에 적는다.
- 끝내기 전에 check-module.mjs로 자체 검사를 실행하고 출력 끝부분을 self_check.output_tail에 넣는다.`

const verifyPrompt = (item, impl, round) => `작업 항목 ${item.id}의 구현을 검증하라(${round + 1}회차).
- 지침: .claude/skills/editor-qa/SKILL.md 의 '항목 검증 모드'
- 작업 계획: ${planPath}
${itemRef(item)}
- 구현 담당 보고:
${show(impl)}
- 자체 검사 결과를 그대로 믿지 말고 직접 다시 실행하라. 수용 기준마다 근거(명령 출력 또는 파일:줄)를 checks에 남긴다.
- 소스 파일을 고치지 않는다.`

const fixPrompt = (item, verdict, round) => `작업 항목 ${item.id}의 검증 불합격 사항을 고쳐라(수정 ${round}/${maxFix}회차).
- 지침: .claude/skills/editor-build/SKILL.md 의 '수정 모드'
- 작업 계획: ${planPath}
${itemRef(item)}
- 검증 결과:
${show(verdict)}
- blocker와 major 지적은 모두 고친다. 지적이 틀렸다고 판단하면 고치지 말고 summary에 근거를 적는다.`

const gatePrompt = (wave, items) => `웨이브 ${wave.id}(${wave.title ?? ''})의 통합 검사를 실행하라.
- 지침: .claude/skills/editor-qa/SKILL.md 의 '웨이브 게이트 모드'
- 작업 계획: ${planPath}
- 이번 웨이브 항목과 소유 파일:
${show(items.map(i => ({ id: i.id, owns: i.owns })))}
- node .claude/skills/editor-qa/scripts/verify.mjs --json 을 실행하고, 오류마다 파일을 소유한 항목 id를 item_id에 적는다.
- 소스 파일을 고치지 않는다.`

const gateFixPrompt = (wave, items, gate, round) => `웨이브 ${wave.id}의 통합 검사 오류를 고쳐라(수정 ${round}/${maxGateFix}회차).
- 지침: .claude/skills/editor-build/SKILL.md 의 '게이트 수정 모드'
- 작업 계획: ${planPath}
- 고칠 수 있는 파일은 아래 항목들의 owns를 합친 범위다. 계약 파일과 앞 웨이브 파일은 고치지 않는다.
${show(items.map(i => ({ id: i.id, owns: i.owns })))}
- 통합 검사 결과:
${show(gate)}
- 반환값의 item_id에는 웨이브 id(${wave.id})를 넣는다.`

// ── 항목 단계 ───────────────────────────────────────────────
// 1단계: 구현. 앞 웨이브 의존 항목이 이번 실행에서 통과하지 못했으면 건너뛴다.
const notPassed = new Set()
const implementStage = async (item, waveId) => {
  const missing = (item.depends_on ?? []).filter(d => notPassed.has(d))
  if (missing.length) return { skip: true, reason: `의존 항목 미통과: ${missing.join(', ')}` }
  const impl = await runAs('editor-engineer', implPrompt(item), {
    phase: '구현', label: `구현:${item.id}`, schema: IMPL,
  })
  return { impl, waveId }
}

// 2단계: 검증과 수정 반복
const verifyStage = async (prev, item) => {
  const base = { id: item.id, wave: prev?.waveId ?? null, rounds: 0 }
  if (!prev) return { ...base, status: 'fail', reason: '구현 단계에서 예외가 났다' }
  if (prev.skip) return { ...base, status: 'skipped', reason: prev.reason }
  let impl = prev.impl
  if (!impl) return { ...base, status: 'fail', reason: '구현 담당이 결과를 반환하지 못했다' }
  if (impl.status === 'blocked') {
    return { ...base, status: 'blocked', impl, contract_change_requests: impl.contract_change_requests ?? [] }
  }
  const changed = new Set(impl.changed_files ?? [])
  let verdict = await runAs('qa-inspector', verifyPrompt(item, impl, 0), {
    phase: '검증', label: `검증:${item.id}#0`, schema: VERDICT,
  })
  let round = 0
  while (!passed(verdict) && round < maxFix) {
    round++
    const fix = await runAs('editor-engineer', fixPrompt(item, verdict ?? { verdict: 'fail', issues: [], note: '검증 담당이 결과를 반환하지 못했다' }, round), {
      phase: '수정', label: `수정:${item.id}#${round}`, schema: IMPL,
    })
    if (!fix) break
    for (const f of fix.changed_files ?? []) changed.add(f)
    if (fix.status === 'blocked') {
      return { ...base, rounds: round, status: 'blocked', impl: fix, verdict, contract_change_requests: fix.contract_change_requests ?? [] }
    }
    impl = fix
    verdict = await runAs('qa-inspector', verifyPrompt(item, fix, round), {
      phase: '검증', label: `검증:${item.id}#${round}`, schema: VERDICT,
    })
  }
  return {
    ...base, rounds: round, status: passed(verdict) ? 'pass' : 'fail',
    changed_files: [...changed], summary: impl.summary, verdict,
  }
}

// ── 웨이브 실행 ─────────────────────────────────────────────
const results = []
const gates = []
let stoppedAt = null

for (let wi = 0; wi < waves.length; wi++) {
  const wave = waves[wi]
  const items = Array.isArray(wave.items) ? wave.items : []
  if (!items.length) continue

  // 앞 웨이브 통합 검사가 끝내 실패했으면 남은 항목을 실행하지 않는다
  if (stoppedAt) {
    for (const item of items) {
      notPassed.add(item.id)
      results.push({ id: item.id, wave: wave.id, status: 'skipped', reason: `웨이브 ${stoppedAt} 통합 검사 실패로 중단`, rounds: 0 })
    }
    continue
  }

  phase('구현')
  log(`웨이브 ${wave.id}: 항목 ${items.length}개 시작`)
  // 항목마다 구현 → 검증·수정을 독립적으로 진행한다(항목 사이 대기 없음)
  const raw = await pipeline(items, item => implementStage(item, wave.id), verifyStage)
  // 웨이브 통합 검사는 웨이브 전체 결과가 필요하므로 여기서 모두 기다린다
  const waveResults = raw.map((r, i) => r ?? { id: items[i].id, wave: wave.id, status: 'fail', reason: '단계 예외로 결과가 없다', rounds: 0 })
  for (const r of waveResults) {
    if (r.wave === null) r.wave = wave.id
    if (r.status !== 'pass') notPassed.add(r.id)
    results.push(r)
  }
  const count = s => waveResults.filter(r => r.status === s).length
  log(`웨이브 ${wave.id}: 통과 ${count('pass')}, 불합격 ${count('fail')}, 계약 대기 ${count('blocked')}, 건너뜀 ${count('skipped')}`)

  // 바뀐 파일이 하나도 없으면 통합 검사를 생략한다
  const touched = waveResults.some(r => (r.changed_files ?? r.impl?.changed_files ?? []).length > 0)
  if (!touched) {
    gates.push({ wave_id: wave.id, passed: false, skipped: true, reason: '이 웨이브에서 바뀐 파일이 없다' })
    log(`웨이브 ${wave.id}: 바뀐 파일이 없어 통합 검사를 생략한다`)
    continue
  }

  phase('통합 검사')
  let gate = await runAs('qa-inspector', gatePrompt(wave, items), {
    phase: '통합 검사', label: `게이트:${wave.id}#0`, schema: GATE,
  })
  let gateRound = 0
  while ((!gate || !gate.passed) && gateRound < maxGateFix) {
    gateRound++
    const fix = await runAs('editor-engineer', gateFixPrompt(wave, items, gate ?? { passed: false, issues: [], note: '통합 검사 담당이 결과를 반환하지 못했다' }, gateRound), {
      phase: '수정', label: `게이트수정:${wave.id}#${gateRound}`, schema: IMPL,
    })
    if (!fix || fix.status === 'blocked') break
    gate = await runAs('qa-inspector', gatePrompt(wave, items), {
      phase: '통합 검사', label: `게이트:${wave.id}#${gateRound}`, schema: GATE,
    })
  }
  gates.push({ ...(gate ?? { wave_id: wave.id, passed: false, issues: [], note: '결과 없음' }), rounds: gateRound })
  if (!gate || !gate.passed) {
    stoppedAt = wave.id
    log(`웨이브 ${wave.id}: 통합 검사 실패. 이후 웨이브를 실행하지 않는다`)
  }
}

const contractRequests = results
  .filter(r => r.status === 'blocked')
  .map(r => ({ item_id: r.id, requests: r.contract_change_requests ?? [] }))
const tally = s => results.filter(r => r.status === s).length
log(`전체 ${results.length}개 항목: 통과 ${tally('pass')}, 불합격 ${tally('fail')}, 계약 대기 ${tally('blocked')}, 건너뜀 ${tally('skipped')}`)

return { planPath, items: results, gates, stoppedAt, contractRequests }
