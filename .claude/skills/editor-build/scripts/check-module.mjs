#!/usr/bin/env node
// 항목 단위 자체 검사
// 사용법(프로젝트 루트에서): node .claude/skills/editor-build/scripts/check-module.mjs <파일...>
// 1) 프로젝트 전체 타입 검사 결과에서 인자로 받은 파일의 오류만 골라 판정한다.
//    같은 웨이브의 다른 항목이 작업 중일 수 있어 다른 파일 오류는 참고로만 출력한다.
// 2) 인자 중 .test.ts(x) 파일만 Vitest로 실행한다.
// 종료 코드: 0 통과, 1 실패, 2 실행 환경 문제
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const norm = (p) => path.relative(root, path.resolve(root, p)).split(path.sep).join('/');
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const files = process.argv.slice(2).filter((a) => !a.startsWith('--')).map(norm);
if (files.length === 0) {
  console.error('사용법: node check-module.mjs <소유 파일...>');
  process.exit(2);
}
if (!existsSync(path.join(root, 'node_modules', 'typescript'))) {
  console.error('typescript가 설치되지 않았다. 프로젝트 루트에서 실행했는지, 스캐폴드의 npm install이 끝났는지 확인하라.');
  process.exit(2);
}

const owned = new Set(files);
const missing = files.filter((f) => !existsSync(path.join(root, f)));

// 타입 검사
const tsc = spawnSync('npx', ['--no-install', 'tsc', '--noEmit', '-p', 'tsconfig.json', '--pretty', 'false'], {
  cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
});
const tscOut = stripAnsi(`${tsc.stdout ?? ''}${tsc.stderr ?? ''}`);
const errs = [];
for (const line of tscOut.split('\n')) {
  const m = line.match(/^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/);
  if (m) errs.push({ file: norm(m[1]), line: Number(m[2]), code: m[4], text: m[5] });
  else if (line.startsWith(' ') && errs.length) errs[errs.length - 1].text += ` ${line.trim()}`;
}
const ownedErrs = errs.filter((e) => owned.has(e.file));
const otherErrs = errs.filter((e) => !owned.has(e.file));
const tscCrashed = tsc.status !== 0 && errs.length === 0;

console.log(`== 타입 검사: 소유 파일 오류 ${ownedErrs.length}건, 다른 파일 오류 ${otherErrs.length}건(참고)`);
for (const e of ownedErrs.slice(0, 40)) console.log(`  ${e.file}:${e.line} ${e.code} ${e.text}`);
if (ownedErrs.length > 40) console.log(`  ... 외 ${ownedErrs.length - 40}건`);
const otherFiles = [...new Set(otherErrs.map((e) => e.file))];
if (otherFiles.length) console.log(`  참고: 오류가 있는 다른 파일 ${otherFiles.slice(0, 10).join(', ')}${otherFiles.length > 10 ? ' ...' : ''}`);
if (tscCrashed) console.log(`  tsc가 오류 형식이 아닌 출력으로 실패했다:\n${tscOut.split('\n').slice(0, 20).join('\n')}`);
if (missing.length) console.log(`  아직 없는 소유 파일: ${missing.join(', ')}`);

// 테스트
const tests = files.filter((f) => /\.test\.tsx?$/.test(f));
let testsOk = true;
if (tests.length === 0) {
  console.log('== 테스트: 인자에 테스트 파일이 없어 건너뜀');
} else {
  const absent = tests.filter((t) => !existsSync(path.join(root, t)));
  if (absent.length) {
    testsOk = false;
    console.log(`== 테스트: 파일 없음 ${absent.join(', ')}`);
  } else {
    const vt = spawnSync('npx', ['--no-install', 'vitest', 'run', ...tests], {
      cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
    });
    testsOk = vt.status === 0;
    const out = stripAnsi(`${vt.stdout ?? ''}${vt.stderr ?? ''}`).trimEnd().split('\n');
    console.log(`== 테스트: ${testsOk ? '통과' : '실패'} (${tests.join(', ')})`);
    console.log(out.slice(testsOk ? -8 : -60).join('\n'));
  }
}

const ok = ownedErrs.length === 0 && !tscCrashed && missing.length === 0 && testsOk;
console.log(`== 결과: ${ok ? '통과' : '실패'}`);
process.exit(ok ? 0 : 1);
