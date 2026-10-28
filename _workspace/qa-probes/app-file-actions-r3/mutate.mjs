// app-file-actions 3회차 검증: file-actions.ts·autosave.ts에 변이를 넣고 src/app/file-actions.test.ts가 잡는지 확인한다.
// 소스는 건드리지 않는다. src 전체를 사본으로 만들어 그 안에서만 바꾼다.
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';

const root = '/Users/robin/Downloads/pixel-editor';
const base = join(root, '_workspace/qa-probes/app-file-actions-r3/mut');
rmSync(base, { recursive: true, force: true });

const FA = 'app/file-actions.ts';
const AS = 'app/autosave.ts';

function rep(from, to) {
  return (s) => (s.includes(from) ? s.replace(from, to) : null);
}

const RESTORE_TAIL = "    store.markDirty();\n    hideBanner();\n    notice('info', '자동 저장한 작업을 복원했습니다');";

const mutants = [
  ['M0-원본', FA, (s) => s],
  // 개정 3 이전 동작: 복원 뒤 markDirty를 부르지 않는다
  ['M1-markDirty빠짐', FA, rep(RESTORE_TAIL, "    hideBanner();\n    notice('info', '자동 저장한 작업을 복원했습니다');")],
  // 순서 뒤바뀜: hideBanner 뒤에 markDirty
  ['M2-hideBanner먼저', FA, rep(RESTORE_TAIL, "    hideBanner();\n    store.markDirty();\n    notice('info', '자동 저장한 작업을 복원했습니다');")],
  // 기록이 깨졌을 때도 저장 안 됨으로 표시
  ['M3-실패에도markDirty', FA, rep("    const parsed = projectApi.parse(record.project);\n", "    const parsed = projectApi.parse(record.project);\n    store.markDirty();\n")],
  // hideBanner 두 번
  ['M4-hideBanner두번', FA, rep(RESTORE_TAIL, RESTORE_TAIL + '\n    hideBanner();')],
  // 팔레트 파일 이름에 원래 이름을 그대로 쓴다
  ['M5-팔레트이름원본', FA, rep("filename: `${stem}.${format}`", "filename: `${doc.name}.${format}`")],
  // 파일 이름은 줄기, gpl Name 줄은 원래 이름
  ['M6-gplName원본', FA, rep('paletteFilesApi.format(doc.palette, format, stem)', 'paletteFilesApi.format(doc.palette, format, doc.name)')],
  // 옛 baseName 방식(trim만 하고 빈 값이면 sprite)
  ['M7-옛baseName', FA, rep('const stem = fileNameApi.stem(doc.name);', "const stem = doc.name.trim() === '' ? 'sprite' : doc.name.trim();")],
  // 시트 JSON을 먼저 내려받는다
  ['M8-시트순서', FA, rep('    files.download(sheet.png);\n    files.download(sheet.json);', '    files.download(sheet.json);\n    files.download(sheet.png);')],
  // 저장 뒤 markSaved 빠짐
  ['M9-save에markSaved없음', FA, rep("    files.download(file);\n    store.markSaved();\n    notice('info', `프로젝트를 저장했습니다", "    files.download(file);\n    notice('info', `프로젝트를 저장했습니다")],
  // 불러오기 알림에 건너뛴 수가 빠짐
  ['M10-알림건너뛴수없음', FA, rep('(건너뛴 중복 ${parsed.skippedDuplicates}개, 잘못된 줄 ${parsed.invalidLines}개)', '')],
  // 새 문서에서 dirty 확인 생략
  ['M11-new확인생략', FA, rep("if (!(await confirmDiscard(NEW_DOCUMENT_CONFIRM, '새 문서'))) return fail(CANCELLED);", '')],
  // 트랜잭션 진행 중에도 쓴다(옛 결함)
  ['A1-트랜잭션무시', AS, rep('    if (inTransaction()) {\n      schedule();\n      return;\n    }\n    write();', '    write();')],
  // revision 조건 없음(markDirty 알림에도 쓴다)
  ['A2-revision조건없음', AS, rep("return !change.live && change.keys.has('revision');", 'return !change.live;')],
  // live 알림도 저장 대상
  ['A3-live포함', AS, rep("return !change.live && change.keys.has('revision');", "return change.keys.has('revision') || change.live;")],
  // 기록의 revision을 0으로 쓴다
  ['A4-revision0', AS, rep('revision: state.revision,', 'revision: 0,')],
  // 경고를 매번 보낸다
  ['A5-경고매번', AS, rep('    if (warned) return;\n', '')],
  // 연속 변경마다 타이머를 새로 걸지 않는다(첫 변경 기준으로 씀)
  ['A6-디바운스없음', AS, rep('  function schedule(): void {\n    cancelTimer();', '  function schedule(): void {\n    if (timer !== null) return;')],
  // 트랜잭션 중 미룬 뒤 다시 시도하지 않는다(취소하면 영영 안 씀)
  ['A7-미룬뒤재시도없음', AS, rep('    if (inTransaction()) {\n      schedule();\n      return;\n    }', '    if (inTransaction()) {\n      return;\n    }')],
];

const out = [];
for (const [name, file, f] of mutants) {
  const orig = readFileSync(join(root, 'src', file), 'utf8');
  const m = f(orig);
  if (m === null || (name !== 'M0-원본' && m === orig)) {
    out.push(`${name}: 변이 적용 실패`);
    continue;
  }
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  cpSync(join(root, 'src'), join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', file), m);
  const testPath = join(dir, 'src/app/file-actions.test.ts');
  let res;
  try {
    const o = execSync(`npx vitest run "${testPath}" 2>&1`, { cwd: root, encoding: 'utf8' });
    res = '통과(변이를 못 잡음) ' + (o.match(/Tests\s+.*$/m)?.[0] ?? '');
  } catch (e) {
    const o = e.stdout ?? '';
    const failed = [...o.matchAll(/ FAIL .*?> (.*)$/gm)].map((x) => x[1].trim());
    res = '실패(잡음) ' + (o.match(/Tests\s+.*$/m)?.[0] ?? '') + '\n    ' + [...new Set(failed)].join('\n    ');
  }
  out.push(`${name}: ${res}`);
  // 사본 src는 크므로 변이한 파일만 남긴다
  const keep = readFileSync(join(dir, 'src', file), 'utf8');
  rmSync(join(dir, 'src'), { recursive: true, force: true });
  writeFileSync(join(dir, file.replace('app/', '')), keep);
}
const text = out.join('\n');
writeFileSync(join(base, '..', 'mutate-result.txt'), text + '\n');
console.log(text);
