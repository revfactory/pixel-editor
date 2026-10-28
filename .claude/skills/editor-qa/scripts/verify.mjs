#!/usr/bin/env node
// 프로젝트 전체 검사: 타입 검사 → 전체 테스트 → 빌드
// 사용법(프로젝트 루트에서): node .claude/skills/editor-qa/scripts/verify.mjs [--json] [--skip-build]
// 단계별 전체 로그는 _workspace/tmp/verify/에 남기고, 요약을 출력한다.
// 종료 코드: 0 모두 통과, 1 하나라도 실패, 2 실행 환경 문제
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const asJson = process.argv.includes('--json');
const skipBuild = process.argv.includes('--skip-build');
const logDir = path.join(root, '_workspace', 'tmp', 'verify');
mkdirSync(logDir, { recursive: true });

if (!existsSync(path.join(root, 'package.json'))) {
  console.error('package.json이 없다. 프로젝트 루트에서 실행하라.');
  process.exit(2);
}
const scripts = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {};
const norm = (p) => path.relative(root, path.resolve(root, p)).split(path.sep).join('/');
// 색 코드가 섞이면 줄 단위 분석이 틀어지므로 지운다
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

function run(step, npmArgs) {
  const r = spawnSync('npm', npmArgs, {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  const out = stripAnsi(`${r.stdout ?? ''}${r.stderr ?? ''}`);
  writeFileSync(path.join(logDir, `${step}.log`), out);
  return { ok: r.status === 0, out, log: norm(path.join(logDir, `${step}.log`)) };
}

const result = { ok: true, steps: {} };

// 1. 타입 검사
if (!scripts.typecheck) {
  result.steps.typecheck = { ok: false, missing_script: true };
} else {
  const r = run('typecheck', ['run', '-s', 'typecheck', '--', '--pretty', 'false']);
  const errors = [];
  for (const line of r.out.split('\n')) {
    const m = line.match(/^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/);
    if (m) errors.push({ file: norm(m[1]), line: Number(m[2]), code: m[4], text: m[5] });
  }
  result.steps.typecheck = { ok: r.ok, error_count: errors.length, errors: errors.slice(0, 60), log: r.log };
}

// 2. 전체 테스트
if (!scripts.test) {
  result.steps.test = { ok: false, missing_script: true };
} else {
  const r = run('test', ['test', '--silent', '--', '--passWithNoTests']);
  const failedFiles = new Set();
  for (const line of r.out.split('\n')) {
    const m = line.match(/(?:FAIL|×|✗)\s+(\S+\.test\.tsx?)/);
    if (m) failedFiles.add(norm(m[1]));
  }
  const summary = r.out.split('\n').map((l) => l.trim()).filter((l) => /^(Test Files|Tests)\s/.test(l));
  result.steps.test = { ok: r.ok, failed_files: [...failedFiles], summary, tail: r.ok ? [] : r.out.trimEnd().split('\n').slice(-40), log: r.log };
}

// 3. 빌드
if (skipBuild) {
  result.steps.build = { ok: true, skipped: true };
} else if (!scripts.build) {
  result.steps.build = { ok: false, missing_script: true };
} else {
  const r = run('build', ['run', '-s', 'build']);
  result.steps.build = { ok: r.ok, tail: r.ok ? [] : r.out.trimEnd().split('\n').slice(-30), log: r.log };
}

result.ok = Object.values(result.steps).every((s) => s.ok);

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const t = result.steps.typecheck, s = result.steps.test, b = result.steps.build;
  console.log(`타입 검사: ${t.ok ? '통과' : '실패'}${t.missing_script ? ' (typecheck 스크립트 없음)' : ` (오류 ${t.error_count}건)`}`);
  for (const e of t.errors ?? []) console.log(`  ${e.file}:${e.line} ${e.code} ${e.text}`);
  console.log(`테스트: ${s.ok ? '통과' : '실패'}${s.missing_script ? ' (test 스크립트 없음)' : ''} ${(s.summary ?? []).join(' | ')}`);
  if (s.failed_files?.length) console.log(`  실패 파일: ${s.failed_files.join(', ')}`);
  for (const l of s.tail ?? []) console.log(`  ${l}`);
  console.log(`빌드: ${b.skipped ? '건너뜀' : b.ok ? '통과' : '실패'}${b.missing_script ? ' (build 스크립트 없음)' : ''}`);
  for (const l of b.tail ?? []) console.log(`  ${l}`);
  console.log(`전체: ${result.ok ? '통과' : '실패'} | 로그: ${norm(logDir)}/`);
}
process.exit(result.ok ? 0 : 1);
