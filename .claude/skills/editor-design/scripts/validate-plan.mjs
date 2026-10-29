#!/usr/bin/env node
// plan.json 형식 검사기
// 사용법: node validate-plan.mjs <plan.json 경로> [--json]
// 오류가 하나라도 있으면 종료 코드 1, 경고만 있으면 0으로 끝난다.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const planPath = args.find((a) => !a.startsWith('--'));
if (!planPath) {
  console.error('사용법: node validate-plan.mjs <plan.json 경로> [--json]');
  process.exit(2);
}

const errors = [];
const warnings = [];
const err = (m) => errors.push(m);
const warn = (m) => warnings.push(m);

let plan;
try {
  plan = JSON.parse(readFileSync(planPath, 'utf8'));
} catch (e) {
  console.error(`읽기 실패: ${planPath}: ${e.message}`);
  process.exit(1);
}

const MODULES = new Set(['core', 'tools', 'render', 'io', 'ui', 'debug', 'app', 'mcp']);
const TEST_REQUIRED = new Set(['core', 'io', 'tools']);
const PRIORITIES = new Set(['MVP', 'next', 'later']);
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const isStrArr = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s.length > 0);
const isRelPath = (p) => !p.startsWith('/') && !p.split('/').includes('..');

if (!Number.isInteger(plan.plan_revision) || plan.plan_revision < 1) err('plan_revision은 1 이상의 정수여야 한다');
if (!isStrArr(plan.contracts) || plan.contracts.length === 0) err('contracts는 비어 있지 않은 문자열 배열이어야 한다');
if (!Array.isArray(plan.waves) || plan.waves.length === 0) err('waves는 비어 있지 않은 배열이어야 한다');

const contracts = new Set(isStrArr(plan.contracts) ? plan.contracts : []);
const itemWave = new Map(); // 항목 id → 웨이브 순번
const waveIds = new Set();
let totalItems = 0;

(plan.waves ?? []).forEach((wave, wi) => {
  const wl = `waves[${wi}]`;
  if (!wave || typeof wave.id !== 'string' || !wave.id) { err(`${wl}.id가 없다`); return; }
  if (waveIds.has(wave.id)) err(`웨이브 id 중복: ${wave.id}`);
  waveIds.add(wave.id);
  if (!Array.isArray(wave.items) || wave.items.length === 0) { err(`${wave.id}: items가 비어 있다`); return; }
  if (wave.items.length > 6) warn(`${wave.id}: 항목 ${wave.items.length}개. 동시에 실행되는 구현 담당 수가 많다(권장 6개 이하)`);

  const ownerInWave = new Map(); // 파일 → 같은 웨이브 안의 소유 항목
  wave.items.forEach((item, ii) => {
    totalItems++;
    const il = `${wave.id}.items[${ii}]`;
    if (!item || typeof item !== 'object') { err(`${il}가 객체가 아니다`); return; }
    // id 형식이 틀려도 나머지 검사는 계속한다. 한 번 실행으로 오류를 모두 보여 주기 위해서다
    if (typeof item.id !== 'string' || !ID_RE.test(item.id)) err(`${il}.id '${item.id}'가 없거나 형식이 틀렸다(영문 소문자·숫자·-)`);
    const id = typeof item.id === 'string' && item.id ? item.id : il;
    if (itemWave.has(id)) err(`항목 id 중복: ${id}`);
    itemWave.set(id, wi);

    for (const f of ['title', 'spec']) if (typeof item[f] !== 'string' || !item[f].trim()) err(`${id}: ${f}가 비어 있다`);
    if (!MODULES.has(item.module)) err(`${id}: module 값 '${item.module}'은 허용 목록(${[...MODULES].join(', ')})에 없다`);
    if (!isStrArr(item.owns) || item.owns.length === 0) err(`${id}: owns가 비어 있다`);
    if (!isStrArr(item.acceptance) || item.acceptance.length === 0) err(`${id}: acceptance가 비어 있다`);
    if (item.depends_on !== undefined && !Array.isArray(item.depends_on)) err(`${id}: depends_on은 배열이어야 한다`);
    if (item.reads !== undefined && !isStrArr(item.reads) && !(Array.isArray(item.reads) && item.reads.length === 0)) err(`${id}: reads는 문자열 배열이어야 한다`);

    const owns = isStrArr(item.owns) ? item.owns : [];
    if (owns.length > 6) warn(`${id}: 소유 파일 ${owns.length}개. 항목을 나눌 수 있는지 검토`);
    for (const f of owns) {
      if (!isRelPath(f)) err(`${id}: owns 경로 '${f}'는 프로젝트 루트 기준 상대 경로여야 한다`);
      if (contracts.has(f)) err(`${id}: 계약 파일 '${f}'을 owns에 넣었다. 계약 파일은 설계자만 고친다`);
      if (ownerInWave.has(f)) err(`${wave.id}: 파일 '${f}'을 ${ownerInWave.get(f)}와 ${id}가 함께 소유한다. 같은 웨이브에서는 동시에 고칠 수 없다`);
      else ownerInWave.set(f, id);
    }

    const tests = item.tests ?? [];
    if (!Array.isArray(tests)) err(`${id}: tests는 배열이어야 한다`);
    else {
      if (TEST_REQUIRED.has(item.module) && tests.length === 0) err(`${id}: ${item.module} 모듈 항목은 tests가 1개 이상이어야 한다`);
      for (const t of tests) {
        if (typeof t !== 'string' || !t.endsWith('.test.ts')) err(`${id}: 테스트 경로 '${t}'는 .test.ts로 끝나야 한다`);
        else if (!owns.includes(t)) err(`${id}: 테스트 파일 '${t}'이 owns에 없다`);
      }
    }
  });
});

// 의존 관계: 앞 웨이브 항목만 가리켜야 한다
(plan.waves ?? []).forEach((wave, wi) => {
  for (const item of wave?.items ?? []) {
    for (const d of item?.depends_on ?? []) {
      if (!itemWave.has(d)) err(`${item.id}: depends_on '${d}' 항목이 계획에 없다`);
      else if (itemWave.get(d) >= wi) err(`${item.id}: depends_on '${d}'는 같은 웨이브이거나 뒤 웨이브에 있다. 앞 웨이브 항목만 의존할 수 있다`);
    }
  }
});

// reads 검사: 같은 웨이브 파일은 읽을 수 없고, 앞 웨이브 파일이면 그 항목에 의존해야 한다
const projectRoot = process.cwd();
const fileOwners = new Map(); // 파일 → [{ id, wi }]
(plan.waves ?? []).forEach((wave, wi) => {
  for (const item of wave?.items ?? []) for (const f of isStrArr(item?.owns) ? item.owns : []) {
    if (!fileOwners.has(f)) fileOwners.set(f, []);
    fileOwners.get(f).push({ id: item.id, wi });
  }
});
(plan.waves ?? []).forEach((wave, wi) => {
  for (const item of wave?.items ?? []) {
    if (!isStrArr(item?.reads)) continue;
    const deps = new Set(item.depends_on ?? []);
    for (const f of item.reads) {
      const owners = (fileOwners.get(f) ?? []).filter((o) => o.id !== item.id);
      const same = owners.filter((o) => o.wi === wi);
      if (same.length) { err(`${item.id}: reads '${f}'는 같은 웨이브의 ${same.map((o) => o.id).join(', ')}가 만드는 파일이다. 동시에 만들어지므로 읽을 수 없다`); continue; }
      const earlier = owners.filter((o) => o.wi < wi);
      if (earlier.length) {
        if (!earlier.some((o) => deps.has(o.id))) warn(`${item.id}: reads '${f}'를 만드는 ${earlier.map((o) => o.id).join(', ')}가 depends_on에 없다`);
        continue;
      }
      if (contracts.has(f) || (item.owns ?? []).includes(f)) continue;
      if (owners.some((o) => o.wi > wi)) { err(`${item.id}: reads '${f}'는 뒤 웨이브 항목이 만드는 파일이다`); continue; }
      if (!existsSync(path.join(projectRoot, f))) warn(`${item.id}: reads '${f}'는 계약 파일도, 앞 웨이브 항목의 파일도 아니고 지금 디스크에도 없다(경로 오타 확인)`);
    }
  }
});

// 기능 추적: MVP 기능은 구현 항목이 있어야 한다
if (!Array.isArray(plan.features) || plan.features.length === 0) err('features가 비어 있다. 명세의 기능과 계획 항목을 연결해야 한다');
else {
  const featureIds = new Set();
  plan.features.forEach((f, fi) => {
    const fl = `features[${fi}]`;
    if (!f || typeof f.id !== 'string' || !f.id) { err(`${fl}.id가 없다`); return; }
    if (featureIds.has(f.id)) err(`기능 id 중복: ${f.id}`);
    featureIds.add(f.id);
    if (!PRIORITIES.has(f.priority)) err(`${f.id}: priority '${f.priority}'는 MVP, next, later 중 하나여야 한다`);
    const items = Array.isArray(f.items) ? f.items : [];
    if (f.priority === 'MVP' && items.length === 0) err(`${f.id}: MVP 기능인데 구현 항목이 없다`);
    for (const i of items) if (!itemWave.has(i)) err(`${f.id}: 항목 '${i}'이 계획에 없다`);
  });
  const covered = new Set(plan.features.flatMap((f) => (Array.isArray(f?.items) ? f.items : [])));
  for (const id of itemWave.keys()) if (!covered.has(id)) warn(`${id}: 어떤 기능에도 연결되지 않았다(여러 기능이 함께 쓰는 항목이면 무시해도 된다)`);
}

const result = { ok: errors.length === 0, plan: planPath, waves: waveIds.size, items: totalItems, errors, warnings };
if (asJson) console.log(JSON.stringify(result, null, 2));
else {
  console.log(`plan: ${planPath} | 웨이브 ${waveIds.size}개, 항목 ${totalItems}개`);
  for (const e of errors) console.log(`오류: ${e}`);
  for (const w of warnings) console.log(`경고: ${w}`);
  console.log(result.ok ? '결과: 통과' : `결과: 실패(오류 ${errors.length}건)`);
}
process.exit(result.ok ? 0 : 1);
