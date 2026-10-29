#!/usr/bin/env node
// 개정 6 검사 판정: MCP 세션 결과(session.json)와 브라우저 결과(headless-run 출력 JSON)를 함께 읽어 묶음별 통과 여부를 낸다.
// 사용법(프로젝트 루트):
//   node _workspace/qa-probes/mcp/r6-check.mjs <midstroke|autosave|transfer> <세션 폴더> <브라우저 결과 JSON> [--group 이름]
// 종료 코드: --group이 있으면 그 묶음이 통과할 때 0, 없으면 모든 묶음이 통과할 때 0. 그 밖은 1(입력 오류는 2).
// 묶음 이름과 뜻은 _workspace/qa-probes/mcp/README.md의 "개정 6" 절에 적었다.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const [kind, sessionDir, browserPath, ...rest] = process.argv.slice(2);
const groupArg = rest[0] === '--group' ? rest[1] : undefined;
if (!kind || !sessionDir || !browserPath) {
  console.error('사용법: node r6-check.mjs <midstroke|autosave|transfer> <세션 폴더> <브라우저 결과 JSON> [--group 이름]');
  process.exit(2);
}

const session = JSON.parse(readFileSync(path.join(sessionDir, 'session.json'), 'utf8'));
const browserOut = JSON.parse(readFileSync(browserPath, 'utf8'));
const b = browserOut.result?.checks ?? {};
const rec = (code) => session.records.find((r) => typeof r.label === 'string' && r.label.startsWith(`${code} `)) ?? null;
const sc = (code) => rec(code)?.structuredContent ?? null;
const text = (code) => rec(code)?.text ?? '';
const SERVER_TIMEOUT = '응답하지 않았다';
const browserClean =
  browserOut.ok === true && (browserOut.console_errors ?? []).length === 0 && (browserOut.page_errors ?? []).length === 0;
const failedFast = (code, ms, word) => {
  const r = rec(code);
  return r !== null && r.isError === true && r.ms < ms && text(code).includes(word) && !text(code).includes(SERVER_TIMEOUT);
};
const autosaveOf = (code) => sc(code)?.summary?.autosave ?? null;

/** 묶음 이름 → { 확인 이름: boolean } */
let groups;
if (kind === 'midstroke') {
  const m02 = rec('M02');
  const h01 = rec('H01');
  const h02 = sc('H02')?.pixels ?? [];
  groups = {
    // 획 도중 요청이 사람의 획을 지우지 않는다(훅의 활성 트랜잭션 거부만으로도 성립)
    humanSafe: {
      browserRan: browserOut.ok === true && b.humanDrawnBeforeRequest === true,
      humanStrokeKeptMid: b.humanStrokeKeptMid === true,
      mcpHeldDuringStroke: b.mcpHeldDuringStroke === true,
      humanStrokeKeptFinal: b.humanStrokeKeptFinal === true,
      longHoldNotAppliedWhileHeld: b.longHoldNotAppliedWhileHeld === true,
      longHoldNotApplied: b.longHoldNotApplied === true,
      longHoldHumanKept: b.longHoldHumanKept === true,
      h01FailedAsBusy: h01 !== null && h01.isError === true && text('H01').includes('그리는 중') && !text('H01').includes(SERVER_TIMEOUT),
      h02Pixels: h02.length === 2 && h02[0]?.color === '#00000000' && h02[1]?.color === '#080808',
      noDialog: b.noDialog === true,
      browserClean,
    },
    // 획 도중 요청이 손을 뗀 뒤 실행되고, 8초를 넘기면 브리지가 '그리는 중' 문구로 답한다(브리지 대기 + main.ts의 isBusy)
    queued: {
      m02Ok: m02 !== null && m02.isError === false,
      m02Waited: m02 !== null && m02.ms >= 1000,
      mcpAppliedAfterRelease: b.mcpAppliedAfterRelease === true,
      undoDepthTwo: b.undoDepthTwo === true,
      afterUndoHumanKept: b.afterUndoHumanKept === true,
      afterUndoMcpGone: b.afterUndoMcpGone === true,
      h01WaitedAboutEight: h01 !== null && h01.ms >= 7000 && h01.ms <= 9800,
      // 획 전에 탭이 띄운 알림('r6-stroking')이 M02 결과에 붙지 않는다(McpToolKit.changeInfo의 noticeSeq 비교)
      m02NoStaleNotice: m02 !== null && m02.isError === false && sc('M02')?.notice === null,
    },
    // palette_edit set이 중복 색을 첫 위치만 남긴다(tools-struct)
    struct: {
      p01Ok: rec('P01') !== null && rec('P01').isError === false,
      p01Palette: JSON.stringify(sc('P01')?.palette ?? null) === JSON.stringify(['#080808', '#c808f8']),
      p01Skipped: sc('P01')?.skippedDuplicates === 1,
    },
    // 실시간 탭에서 읽기 도구가 동작한다(tools-read)
    read: {
      m03Rows: rec('M03') !== null && rec('M03').isError === false && (sc('M03')?.rows ?? []).length === 16,
      m05Rows: rec('M05') !== null && rec('M05').isError === false && (sc('M05')?.rows ?? []).length === 16,
      h02Ok: rec('H02') !== null && rec('H02').isError === false,
    },
    // 실시간 탭 문서를 파일로 내보낸다(tools-file)
    file: {
      f01Ok: rec('F01') !== null && rec('F01').isError === false && (sc('F01')?.bytes ?? 0) > 0,
      f01Path: String(sc('F01')?.path ?? '').endsWith('r6-midstroke-export.png'),
    },
  };
} else if (kind === 'autosave') {
  const a01 = autosaveOf('A01');
  const b01 = autosaveOf('B01');
  const c01 = autosaveOf('C01');
  const c03 = autosaveOf('C03');
  const b03 = sc('B03')?.pixels ?? [];
  groups = {
    // 화면 버튼(사람) 경로와 기록 복원은 개정 5와 같다
    interactiveKept: {
      browserRan: browserOut.ok === true,
      storedB: b.storedB === true,
      bannerShownB: b.bannerShownB === true,
      b02Ok: rec('B02') !== null && rec('B02').isError === false,
      b03Pixel: b03[0]?.color === '#c808f8',
      bannerHiddenAfterB: b.bannerHiddenAfterB === true,
      restoredPixelB: b.restoredPixelB === true,
      dirtyAfterB: b.dirtyAfterB === true,
      humanRestoreShowsDialog: b.humanRestoreShowsDialog === true,
      humanBannerKeptAfterError: b.humanBannerKeptAfterError === true,
      humanDiscardHides: b.humanDiscardHides === true,
      noPageErrors: b.noPageErrors === true,
    },
    // 훅·MCP 경로는 대화상자 없이 바로 실패한다(N8)
    quiet: {
      hookNoRecordQuiet: b.hookNoRecordQuiet === true,
      a02FailedFast: failedFast('A02', 2000, '자동 저장'),
      noDialogA: b.noDialogA === true,
      c02FailedFast: failedFast('C02', 2000, '열 수 없'),
      noDialogB: b.noDialogB === true,
      noDialogC: b.noDialogC === true,
      bannerShownC: b.bannerShownC === true,
      c05Ok: rec('C05') !== null && rec('C05').isError === false,
      bannerHiddenAfterC: b.bannerHiddenAfterC === true,
      browserClean,
    },
    // editor_status의 summary.autosave가 배너 상태를 보여 준다
    status: {
      a01NoBanner: a01 !== null && a01.bannerVisible === false && a01.savedAt === null,
      b01Banner: b01 !== null && b01.bannerVisible === true && typeof b01.savedAt === 'string',
      c01Banner: c01 !== null && c01.bannerVisible === true,
      c03BannerKept: c03 !== null && c03.bannerVisible === true,
    },
    // 배너가 떠 있는 동안 한 작업이 버리기 직후 기록된다(AutosaveHandle.saveNow)
    bannerWork: {
      discardSavesBannerWork: b.discardSavesBannerWork === true,
    },
    // 앞 호출의 알림(복원 실패 오류, 탭의 'r6-phaseC')이 그리기 결과에 붙지 않는다(McpToolKit.changeInfo)
    notice: {
      // 브라우저 스크립트가 중간에 멈추면 호출이 헤드리스로 넘어가 이 검사가 뜻 없이 통과하므로 실시간 대상인지도 본다
      c04Live: sc('C04')?.target === 'live',
      c04NoStaleNotice: rec('C04') !== null && rec('C04').isError === false && sc('C04')?.notice === null,
    },
    // autosave_resolve가 배너 상태를 먼저 확인하고 결과에 배너 상태를 싣는다(tools-doc)
    toolsDoc: {
      a02BannerWord: text('A02').includes('배너'),
      b02AutosaveHidden: sc('B02')?.autosave?.bannerVisible === false,
    },
  };
} else if (kind === 'transfer') {
  const t05 = sc('T05');
  const t09 = sc('T09');
  const t10 = sc('T10');
  groups = {
    // 새 대상이 dirty면 discard 없이 옮기지 않고 모드도 그대로다(N9)
    refused: {
      browserRan: browserOut.ok === true && b.userDrew === true,
      t04Refused: rec('T04') !== null && rec('T04').isError === true && text('T04').includes('저장하지 않은 변경') && text('T04').includes('discard'),
      t05ModeKept: t05?.status?.mode === 'headless',
      tabKeptAfterRefusal: b.tabKeptAfterRefusal === true,
      noDialog: b.noDialog === true,
      browserClean,
    },
    // discard: true면 옮기고, 옮긴 문서는 저장 안 됨으로 남는다
    discard: {
      t09Transferred: rec('T09') !== null && rec('T09').isError === false && t09?.transferred === true,
      t10Dirty: t10?.summary?.dirty === true && t10?.summary?.name === 'claude-sprite',
      transferredWithDiscard: b.transferredWithDiscard === true,
      dirtyAfterTransfer: b.dirtyAfterTransfer === true,
    },
  };
} else {
  console.error(`알 수 없는 종류: ${kind}`);
  process.exit(2);
}

const summary = {};
for (const [name, checks] of Object.entries(groups)) {
  const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
  summary[name] = { pass: failed.length === 0, failed, checks };
}
const pass = Object.values(summary).every((g) => g.pass);
if (groupArg !== undefined && !(groupArg in summary)) {
  console.error(`묶음 '${groupArg}'이 없다. 있는 묶음: ${Object.keys(summary).join(', ')}`);
  process.exit(2);
}
console.log(JSON.stringify({ kind, pass, groups: summary }, null, 2));
const exitPass = groupArg === undefined ? pass : summary[groupArg].pass;
process.exit(exitPass ? 0 : 1);
