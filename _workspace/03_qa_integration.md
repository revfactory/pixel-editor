# 통합 검증 결과

- 대상: 계획 개정 6(`_workspace/01_architect_plan.json`, 항목 56개 모두 pass, `_workspace/02_build_status.json` 기준). 개정 6은 개정 5 통합 검증의 N7·N8(major), B42·N9·N4(minor)와 MCP 검토 문제 1\~4를 고치는 수정 항목 12개(R6-W1\~R6-W3)다.
- 검증일: 2026-10-28. 이전 판(개정 5 시점): `_workspace/tmp/r5-reports/03_qa_integration.md`.
- 실행 환경
  - 메인 개발 서버 5180(PID 20200)은 건드리지 않았다. 설계자 자료 `r6-run.sh`(midstroke·autosave·transfer)는 지시대로 5180과 브리지 5199로 실행했다. 실행 전 5199가 비어 있음을 확인했고, 스크립트의 잠금 폴더가 동시 실행을 막았다.
  - 그 밖의 실시간 실험(개정 5 재현 자료 재실행 일부, 새 확인 자료)은 직접 띄운 개발 서버 5181(`PXE_MCP_PORT=5198`, PID 8296)과 브리지 5198로 했다. 같은 시각에 UX·MCP 검토 담당이 5180 탭을 열고 있어, 5199로 실행한 `qa-int-r5-transfer` 재실행에서 다른 담당의 탭이 내 브리지에 함께 붙은 것을 보았기 때문이다(참고 3번).
  - 끝난 뒤 PID 8296만 껐고, `lsof`로 5181·5197·5198에 대기 중인 프로세스가 없고 내가 띄운 `src/mcp/server.ts` 프로세스가 남지 않았음을 확인했다. 소스 파일은 고치지 않았다.
- 확인용 자료(이번에 만든 것)
  - `_workspace/qa-probes/mcp-int/qa-r6-pair.sh`: MCP 호출 목록과 브라우저 시나리오 한 쌍을 실행한다(포트·주소를 환경 변수로 바꿀 수 있고 `r6-run.sh`와 같은 잠금을 쓴다)
  - `_workspace/qa-probes/browser/qa-int-r6-other.mjs` + `mcp-int/calls-r6-other.json`: r6-midstroke가 다루지 않는 쓰기 경로 4개(draw_stroke, layer_edit add, project_save, 이동 도구 중 draw_pixel_map)의 사람 조작 대기
  - `_workspace/qa-probes/browser/qa-int-r6-dialog.mjs` + `mcp-int/calls-r6-dialog.json`: 새 문서 대화상자가 열린 동안 Claude가 그린 작업(N10)
  - `_workspace/qa-probes/mcp-int/ws-origin-v2.mjs` + `calls-origin-v2.json`: Origin 검사와 개정 5 탭(hookVersion 2) 거부
  - `_workspace/qa-probes/mcp-int/calls-r6-n4.json`: 팔레트 이름 줄기(N4)와 팔레트 중복 규칙(헤드리스)
  - `_workspace/qa-probes/browser/qa-int-r6-n3.mjs`: 이전 minor N3 재확인
  - 결과: `_workspace/tmp/qa-int-r6/`(verify, runs/, pairs/, edgeclick, core-dpr1 등), 스크린샷 `_workspace/tmp/ux/qa-int-r6-*.png`

## 요약

| 구분 | 통과 | 실패 | 미확인 |
| --- | --- | --- | --- |
| 아키텍처 경계 B1\~B52 | 52 | 0 | 0 |
| 스킬 필수 경계 10개(MCP 경계 2개 포함) | 10 | 0 | 0 |
| 추가 경계 N1\~N10 | 7(N1·N4·N5·N6·N7·N8·N9) | 3(N2·N3 이전부터, N10 새로 찾음, 모두 minor) | 0 |
| 개정 6 `(브라우저)` 수용 기준 22개 | 22 | 0 | 0 |
| 개정 6 MVP 기능(F-mcp-live-safety)과 개정 6으로 기준이 바뀐 기능 3개의 진입점·액션·테스트 | 4 | 0 | 0 |

문제: blocker 0, major 0, minor 3(새로 찾은 1건 N10, 이전부터 이어진 2건 N2·N3).

**출시 판단: 출시 가능.** blocker·major가 없다.

- 개정 5의 major 2건이 모두 해소되었다. 사람이 펜·도형·이동 도구로 누르고 있거나 화면을 끄는 동안 온 Claude의 쓰기 호출(draw_pixel_map, draw_stroke, layer_edit, project_save)은 손을 뗀 뒤 32\~67ms 안에 실행되고 사람의 작업은 그대로 남는다(N7). 10초 동안 누르면 Claude 호출은 8007ms에 "그리는 중" 문구로 끝나고 아무것도 칠하지 않는다. 자동 저장 기록이 없는 탭에서 `autosave_resolve`는 1ms 만에 배너 문구로 실패하고 대화상자가 뜨지 않는다(N8).
- minor B42·N9·N4도 해소되었다. 개정 5 재현 자료를 그대로 다시 돌린 결과가 고친 동작과 맞다(이전 문제 표).
- 새로 찾은 N10은 사람이 "새 문서" 대화상자(또는 열기 파일 선택 창)를 연 동안 Claude가 그린 작업이 사람이 확인을 누를 때 저장 안 됨 확인 없이 지워지고 실행 취소로도 돌아오지 않는 문제다. 사람이 문서를 바꾸겠다고 고른 경우에만 생기고 사람의 작업은 잃지 않으므로 minor로 둔다. 계약 변경 없이 `src/app/file-actions.ts` 안에서 고칠 수 있다.

## 이전 문제의 현재 상태

| 이전 문제 | 심각도 | 상태 | 재현 자료 다시 실행 결과(근거) |
| --- | --- | --- | --- |
| N7 실시간 탭에서 사람 획 도중 MCP 그리기가 사람 획을 지움 | major | 해소 | `bash _workspace/qa-probes/mcp/r6-run.sh midstroke` 종료 코드 0, 5개 묶음(humanSafe·queued·struct·read·file) 판정 실패 0(`_workspace/tmp/qa-int-r6/runs/midstroke.out`). M02 `draw_pixel_map`은 1589ms 기다린 뒤 성공, 브라우저 `applyMs` 67, 최종 셀에 사람 획 9화소(`.AAAAA` + 세로 4화소)와 MCP 2×2(`JJ`)가 함께 있고 `undoDepth` 0 → 2, `edit_undo` 한 번 뒤 사람 획만 남음. H01(10초 누름)은 8007ms에 `BRIDGE_BUSY_MESSAGE`. 개정 5 자료 `qa-int-r5-midstroke.mjs`는 버튼을 누른 채 MCP 화소가 칠해지기를 기다리므로 고친 동작에서는 끝나지 않는다. 결정 D70(아키텍처 13-6절 6)대로 같은 조작의 r6-midstroke로 판정했다. 추가로 `qa-int-r6-other.mjs`에서 draw_stroke·layer_edit add(획을 끝내는 액션)·project_save·이동 도구 끌기 중 draw_pixel_map도 모두 기다렸다가 실행됨(아래 B49) |
| N8 `autosave_resolve` 실패 시 모달 대화상자와 10초 시간 초과 | major | 해소 | 개정 5 자료를 그대로 실행(`qa-r6-pair.sh calls-autosave.json qa-int-r5-autosave.mjs`, 5180·5199): 브라우저 `aMs` 257, `dialogsDuringA`·`dialogsAfterA`·`dialogsB` 빈 배열, `restored.px` `#c808f8`, `bannerAfter.hidden` true. 세션 A01 1ms, 문구 "자동 저장 복원 배너가 떠 있지 않아 …"(‘응답하지 않았다’ 없음). `r6-run.sh autosave` 6개 묶음 판정 실패 0. 기록 없는 탭의 훅 `run({type:'autosave.restore'})`도 0ms에 ok false, 대화상자 0(`hookA`) |
| B42 대상 바뀐 첫 호출이 실패하면 `targetSwitched` 누락 | minor | 해소 | `npx vitest run _workspace/qa-probes/qa-int-r5-switched.probe.test.ts`: 8개 모두 통과(개정 5에서 실패한 7개 포함). 각 도구 `failedHasSwitched` true, 다음 호출 `nextHasSwitched` false(`_workspace/tmp/qa-int-r6/r5-switched-verbose.txt`). 개정 6에서 더한 탭 바뀜 알림도 실제로 온다: r6-autosave의 "B 단계 대기"·"C 단계 대기"(탭 새로 고침, 탭 번호 2 → 3 → 4) 결과에 "다른 브라우저 탭(…)이 연결되어 …" |
| N9 `editor_target {transfer:true}`가 저장 안 한 탭 문서를 덮어씀 | minor | 해소 | `r6-run.sh transfer` 종료 코드 0(refused·discard). T04 거부 문구에 `TARGET_TRANSFER_DIRTY_MESSAGE`와 `discard: true` 안내, 탭 문서 `user-work` 16×16·`#080808` 8화소·`undoDepth` 2 그대로, T05 모드 headless 유지. T09 `discard: true`로 옮긴 뒤 탭 `dirty` true. 개정 5 자료 `qa-int-r5-transfer.mjs` 재실행: T08이 같은 문구로 거부되어 모드가 headless로 남고, 그래서 T11 알림이 헤드리스로 가 브라우저 쪽이 시간 초과로 끝났다. `_workspace/qa-probes/mcp/README.md` 개정 6 절에 적힌 예상 결과와 같다 |
| N4 `.gpl` `Name:` 줄 | minor | 해소 | 헤드리스 MCP `doc_new {name:'hero/run:1'}` → `palette_save` 결과 파일 2행 `Name: hero_run_1`, `fileNameApi.stem('hero/run:1')` 값 `"hero_run_1"`과 같다. 코드 `src/debug/hook.ts:381` |
| N2 태그 범위 | minor | 남음 | `_workspace/qa-probes/qa-int-tags.probe.test.ts` 관찰 테스트 2개가 그대로 통과(결함 유지). `src/core/commands.ts` 수정 시각 2026-10-14 |
| N3 효과 패널 select 초점 뒤 단축키 | minor | 남음 | `qa-int-r6-n3.mjs`: select 조작 뒤 `document.activeElement` SELECT, KeyE 뒤 도구 `pen`(지우개로 바뀌지 않음). `src/ui/effects-panel.ts` 수정 시각 2026-10-14 |
| N1·N5·N6 | major·major·minor | 해소 유지 | 아래 "입력 → 화소 좌표" 실행 결과 |

개정 6에서 동작을 의도해서 바꾼 곳의 이전 자료 판정:

- `_workspace/qa-probes/debug-hook-mcp-midstroke.probe.test.ts`(개정 5 항목 검증 관찰 테스트)는 이번에 실패한다. 이 테스트는 옛 동작(획 도중 `drawPixelMap`이 ok true로 칠하고 사람 획을 취소)을 단언한다. 출력은 `{"r":{"ok":false,"message":"화면에서 그리는 중인 획…","changed":0},"strokeCancelled":false,"pixel00":"#080808","pixel20":"#080808","undoDepth":1}`이고, 아키텍처 8-2절의 "활성 트랜잭션이 있으면 `HOOK_STROKE_ACTIVE_MESSAGE`로 ok=false"와 같다. 결함이 아니라 기대값이 옛 동작이다.
- `qa-int-r5-midstroke.mjs`는 위 표에 적은 대로 D70에 따라 r6-midstroke로 대신했다.

## 실행 검사 결과

| 검사 | 결과 | 근거 |
| --- | --- | --- |
| `verify.mjs` 타입 검사 | 통과 | `_workspace/tmp/qa-int-r6/verify.json`: `"typecheck":{"ok":true,"error_count":0}` |
| `verify.mjs` 전체 테스트 | 통과 | `"Test Files  48 passed (48)"`, `"Tests  1424 passed (1424)"`(개정 5는 1284개) |
| `verify.mjs` 빌드 | 통과 | `✓ 78 modules transformed`, `dist/assets/index-J5362LdR.js 196.95 kB` |
| 배포 빌드 내용 | 통과 | `dist/assets/index-J5362LdR.js`에서 `__pxe_mcp`·`pxe-mcp-status`·`WebSocket`·`node:`·`require("ws")`·`bridge`·`PXE_MCP`·`drawPixelMap`·`BRIDGE_BUSY` 모두 0회. `automationDispatch` 1회와 `isBusy` 11회는 DEV 분기 밖의 `createAppCore`·단축키 코드다(`src/main.ts:190`, `:470`) |
| MCP 도구 목록 | 통과 | `PXE_MCP_PORT=5197 mcp-session.mjs --list-only`: 도구 31개, connectMs 289, toolsJsonBytes 47198, 약 11237토큰, 안내문 1569자 |
| 커버리지 | 통과 | `mcp-coverage.mjs`: "액션 55개: 도구 54, 제외 1, 누락 0", "훅 함수 19개: 도구 18, 제외 1, 누락 0", "오류 0건, 경고 0건" |
| 입력 스키마·묶음 크기·개정 6 설명 | 통과 | `_workspace/tmp/qa-int-r6/scripts/schema-check.ts`: 31개 모두 최상위 `type:"object"`, 유니언 없음, 모든 속성에 description. 묶음 크기 doc 7159/7200, draw 11102/11600, struct 8289/9100, read 6094/6400, file 6695/6800. `editor_target`에 `discard` 속성과 설명, `autosave_resolve`·`editor_status` 설명에 `summary.autosave`, `effect_replace_color`에 `export_sheet`·`직접`, `view_image`에 `maxSize`·`grid: false`, `palette_edit`에 "set은 중복 색을 한 번만 넣는다" |
| stdio 수명 | 통과 | `stdio-lifecycle.mjs`(5197): stdout 2줄 모두 JSON, stdin 닫은 뒤 5ms에 종료 코드 0, 포트 해제. 포트 사용 중이면 헤드리스로 시작하고 `listening:false`와 `PXE_MCP_PORT` 안내 |
| 기존 통합 시나리오(회귀) | 통과 | `qa-int-core.mjs --dpr 1`(5181, MCP 없음): 판정 41개 중 실패 0, 콘솔·페이지 오류 0(`_workspace/tmp/qa-int-r6/core-dpr1.json`). 개정 5 결과도 41개 중 0 |
| 실시간 연결 회귀 r5-live | 통과 | `qa-r6-pair.sh r5-live.json r5-live-browser.mjs`(5181·5198): `summary.failures` 0, L3 `#080808`, L5 `current:"headless"`·live 고정 `npm run dev` 안내 오류, 브라우저 `pass` true·`l2`·`l4` true, 오류 0 |
| 개정 6 검사 자료 | 통과 | `r6-run.sh midstroke`·`autosave`·`transfer`(5180·5199) 모두 종료 코드 0, 13개 묶음 `failed` 빈 배열 |

## 모듈 경계 대조 (표)

### 개정 6 경계(B49\~B52)

| ID | 경계 | 결과 | 근거 |
| --- | --- | --- | --- |
| B49 | 사람 획 → 브리지 대기 | 통과 | 생산자 `src/ui/canvas-input.ts:408-410`(`panning !== null \|\| (active !== null && active.tool.isBusy())`), 연결 `src/main.ts:505`(`isBusy: () => canvasInput.isBusy()`), 소비자 `src/debug/bridge-client.ts:458-475`(받는 즉시 실행 조건: 줄이 비었고 읽기거나 누르지 않음), `:439-456`(줄 처리: 손을 뗐으면 실행, 읽기는 실행, 8초 넘은 쓰기는 `BRIDGE_BUSY_MESSAGE`). 메서드 분류 `BRIDGE_WAIT_WHILE_BUSY`(`src/debug/types.ts`)가 아키텍처 13-6절 표와 같다. 실행: r6-midstroke `queued`(M02 1589ms 뒤 성공, `applyMs` 67, H01 8007ms), `qa-int-r6-other.mjs` 16개 판정 모두 true(펜 획 중 draw_stroke 1537ms·손 뗀 뒤 32ms, 사각형 끌기 중 layer_edit add 1436ms·37ms, Space 화면 끌기 중 project_save 1439ms·61ms, 이동 도구 끌기 중 draw_pixel_map 1432ms·46ms). 누르는 동안 `editor_status`는 1ms(O02). project_save가 쓴 파일에는 끝난 사람 획·사각형·MCP 획이 모두 들어 있다(`_workspace/tmp/qa-int-r6/qa6-other.saved-rows.txt`). 소켓 닫힘 때 줄 버리기·순서는 `bridge-client.test.ts:661`, `:758` |
| B50 | 자동화 디스패처 | 통과 | `src/main.ts:190`이 같은 `fileDeps`에 `interactive: false`로 두 번째 처리기를 만들고 `:481`이 훅에 넘긴다. `src/app/file-actions.ts:63-71`(대화상자 없이 알림 뒤 실패), `:218`(대화상자가 필요한 다섯 액션은 `FILE_ACTION_NEEDS_DIALOG_MESSAGE`). 실행: r6-autosave `quiet`(훅 0ms, MCP 1ms, 대화상자 0)·`interactiveKept`(사람이 배너 [복원]을 누르면 깨진 기록 오류 대화상자가 뜨고 배너가 남으며 [버리기]로 닫힘) 통과 |
| B51 | 배너 상태 | 통과 | `src/main.ts:169-178`(숨길 때 `DEBUG_AUTOSAVE_NONE`), `:207`(보일 때 `{bannerVisible: true, savedAt}`), `:213`(사본), `src/debug/hook.ts:191-196`, `:247`, `src/mcp/tools-doc.ts:379`(배너 없으면 run 없이 실패). 실행: A01 `{false,null}`, B01 `{true,"2026-10-28T12:00:36.608Z"}`, B02 복원 결과 `autosave {false,null}`, C01·C03(깨진 기록 복원 실패 뒤) `{true,…}` 유지, C05 버리기 뒤 `{false,null}`. 헤드리스 `editor_status`의 `summary.autosave`는 `{bannerVisible:false, savedAt:null}`(`pairs/origin-v2/session.json`) |
| B52 | 대상 옮기기 확인 | 통과 | `src/mcp/router.ts:223-255`(모드를 바꾸기 전에 옮길 곳 `summary()`를 읽고 dirty·discard 없음이면 모드를 그대로 두고 거부), `:306`(`loadProject(text, {markDirty: true})`), `src/mcp/tools-doc.ts:160`(스키마의 `discard`를 `setMode`로 전달), `src/debug/hook.ts:402-410`. 실행: r6-transfer `refused`·`discard` 통과(위 이전 문제 표 N9) |

### 개정 6에서 확인 항목이 늘어난 경계

| ID | 결과 | 근거 |
| --- | --- | --- |
| B13 파일 액션 | 통과 | interactive false에서 `dialogs`·`files.pickText`를 부르지 않는다(`file-actions.test.ts:1399`, `:1416`, `:1494` 통과, 브라우저 `quiet`). interactive를 생략한 기존 테스트가 그대로 통과(전체 1424개). 대화상자가 열린 동안 바뀐 문서를 확인 없이 버리는 문제는 확인 항목 밖이라 N10으로 따로 적었다 |
| B29 자동 저장 | 통과 | `src/app/autosave.ts:94`(`saveNow`), `src/main.ts:177`. 브라우저 `bannerWork`: 배너 중 MCP가 그린 C04 뒤 버리기(C05) 직후 기록 revision 1이 지금 revision 1과 같다(`recordAtC`) |
| B32 디버그 훅 | 통과 | `src/main.ts:481`(`dispatch: core.automationDispatch`), `src/debug/hook.ts:323-325`·`:412-416`(활성 트랜잭션이면 도구·트랜잭션 전에 거부). 브라우저 직접 경로 대신 실제 펜 도구로 확인한 `hook-mcp.test.ts:678`, `:720` 통과 |
| B40 브리지 메시지 | 통과 | 실제 서버(5198)에 Origin 없음·`http://evil.example`·`https://localhost:5181`·`http://localhost.evil.example:80`은 403, `http://127.0.0.1:5181`·`http://localhost:5181`은 연결. hello `hookVersion: 2`(개정 5 탭)는 `compatible:false`로 보이고 auto는 헤드리스, live 고정은 "훅 버전이 서버와 달라(탭 2, 서버 3)" 오류(`pairs/origin-v2/session.json`). 대기 응답은 8007ms로 서버 제한 10초보다 먼저 왔다 |
| B42 대상 고르기 → 도구 | 통과 | 이전 문제 표 B42. 도구 파일에서 acq 없이 `kit.fail`을 부르는 곳은 acquire 앞의 입력 검사뿐이다(`tools-read.ts:100`, `:157`, `tools-struct.ts:317`, `:392`, `:474`, `:562` 등). 예외로 `tools-doc.ts:161`은 `setMode` 실패 문구이고 acquire를 부르지 않는 경로다. 각 묶음 테스트가 파일 검색으로 같은 규칙을 확인한다(`tools-doc.test.ts:265`, `tools-struct.test.ts:784` 등) |
| B44 도구 공통 도우미 | 통과 | `src/mcp/tool-kit.ts:48-60`(계약 문구 모양), `:88-95`(`afterAcquire`), `:106`(`noticeSeq` 비교). 실행: r6-midstroke M02 결과 `notice` null(획 전 탭 알림 'r6-stroking'이 붙지 않음), r6-autosave `notice` 묶음 통과, 알림을 만든 호출(B02 복원, A03 `notice_set`)에는 알림이 실림 |
| B47 브라우저 조립 | 통과 | `src/main.ts:473-506` DEV 분기에서만 동적 import, `isBusy` 연결, 배포 빌드에 관련 문자열 0회(실행 검사 결과 표) |

### 개정 5 경계(B38\~B48)

| ID | 결과 | 근거 |
| --- | --- | --- |
| B38 훅 확장 | 통과 | `pixel-map.ts`·`preview-image.ts`는 개정 6에서 바뀌지 않았다(수정 시각 2026-10-28 17:28, 개정 6 계약 변경 19:28 이전). `hook-mcp.test.ts` 통과. 실시간 `read_pixel_map`·`pixel_read`·`view_image` 동작(r6 `read` 묶음, r5-live 미리보기 512×512) |
| B39 대상 인터페이스 | 통과 | 두 대상이 같은 훅 함수를 같은 인자로 부른다(r5-live·r6 자료의 실시간 결과와 헤드리스 결과 형식 동일). 실시간 Error 문구가 그대로 전달된다: H01 결과 텍스트가 `BRIDGE_BUSY_MESSAGE` 원문과 같다 |
| B41 브리지 상태 경로 | 통과 | 5181 탭은 5198이 비어 있는 동안 연결하지 않고(`/__pxe_mcp/status` → `{"available":false,"port":5198}`), 콘솔 오류 0(`core-dpr1.json`) |
| B43 경로 제한 | 통과 | `src/mcp/files.ts` 개정 6 변경 없음. `files.test.ts`·`tools-file.test.ts` 통과. 실시간 `export_png`가 `_workspace/tmp/mcp/r6-midstroke-export.png`에 씀(r6 `file` 묶음) |
| B45 도구 묶음 → 서버 | 통과 | 실행 검사 결과 표의 스키마·묶음 크기 |
| B46 커버리지 표 | 통과 | `mcp-coverage.mjs` 오류 0, `qa-int-r5-coverage-calls.probe.test.ts` 통과 |
| B48 stdio 진입점 | 통과 | 실행 검사 결과 표의 stdio 수명 |

### 개정 4까지의 경계(B1\~B37)

| ID | 결과 | 근거 |
| --- | --- | --- |
| B1\~B12, B14\~B28, B30, B31, B33\~B37 | 통과(회귀 없음) | 개정 6에서 바뀐 소스는 계획 항목 `owns`의 파일뿐이다(`src/debug/hook.ts`, `bridge-client.ts`, `src/app/file-actions.ts`, `autosave.ts`, `src/main.ts`, `src/mcp/router.ts`, `tool-kit.ts`, `tools-*.ts`, 테스트 파일, README). `src/core`·`src/tools`·`src/render`·`src/ui`·`src/io`의 파일은 마지막 수정이 2026-10-14 이하다(`find … -newermt 2026-10-15` 결과 0건). 전체 테스트 1424개, `qa-int-core.mjs` 41개 판정 통과 |
| B13, B29, B32 | 통과 | 위 "개정 6에서 확인 항목이 늘어난 경계" 표 |

### 스킬 필수 경계

| 경계 | 결과 | 근거 |
| --- | --- | --- |
| 도구 → 히스토리 | 통과 | r6-midstroke: 사람 획 1개와 MCP 그리기 1개가 `undoDepth` 2단계, 실행 취소 한 번이 MCP 화소만 지움. 사람 획 도중 MCP 요청이 사람의 트랜잭션을 취소하지 않는다(N7 해소). `qa-int-core.mjs` 실행 취소 판정 통과 |
| 문서 → 렌더러 | 통과 | `qa-int-core.mjs` 41개, 렌더러 코드 변경 없음 |
| 입력 → 화소 좌표 | 통과 | `qa-int-r1-edgeclick.mjs`(줌 16): 배율 1에서 장치 화소 줄 312, 강제 배율 1.25(`--force-dsf 1.25`, 결과 dpr 1.25)에서 줄 361을 정수 좌표로 클릭해 `(10,10)`만 칠해짐(`10,9`는 그대로). `qa-int-r1-edgeclick-z1.mjs`(줌 1): 배율 1·강제 1.25 모두 행 20이 보이는 줄을 x 10·32·50에서 클릭해 `[[x,20]]`만 칠해짐(`_workspace/tmp/qa-int-r6/edgeclick*.json`) |
| 단축키 → 도구·액션 | 통과 | `src/ui/keymap.ts` 변경 없음, `input.test.ts` 통과, `src/main.ts:470` 조건 그대로. select 초점 뒤 단축키 불편은 N3(minor, 이전부터) |
| UI → 상태 저장소 | 통과 | `qa-int-core.mjs` 41개 판정 |
| 문서 → 내보내기 | 통과 | `io/export.ts` 변경 없음. 실시간 `export_png`(r6 `file`) |
| 저장 → 불러오기 | 통과 | `project_save` 파일을 `projectApi.parse`로 다시 읽어 레이어 2개·셀 화소가 탭 상태와 같음(`qa6-other.saved-rows.txt`). 옮기기 왕복(T09) 뒤 탭 셀 `#08f8f8` 2화소 |
| 색 문자열 ↔ RGBA | 통과 | 팔레트 중복 규칙이 RGBA 비교를 쓴다: `palette_edit set ['#080808','#080808','#ff0000']` → `['#080808','#ff0000']`·`skippedDuplicates` 1, `update index 1 '#080808'` → changed false·"이미 팔레트 0번에 있는 색", `doc_new palette` 중복 → `skippedDuplicates` 1(`pairs/n4/session.json`) |
| MCP 도구 → 대상 | 통과 | 두 대상이 같은 `PxeDebugApi` 함수를 같은 인자로 부른다. 커버리지 표의 `tool`이 실제 등록 이름과 같다(오류 0). 실시간 쓰기 호출은 브리지 대기를 거치고, 헤드리스는 `isBusy`가 없어 바로 실행한다(`bridge-client.test.ts:599`) |
| Node 코드 ↔ 브라우저 코드 | 통과 | `grep -rln "mcp/" src --include='*.ts'`의 `src/mcp/` 밖 결과는 `src/debug/types.ts`(주석), `src/debug/bridge-client.test.ts`(문자열)뿐이다. `src/mcp/`는 `ui`·`main.ts`·`browser-files`를 가져오지 않는다(`src/mcp/headless.ts:13`의 `render/types`는 `import type`). 배포 빌드에 `ws`·`node:` 0회 |

### 추가 경계(N1\~N10)

| ID | 경계 | 생산자 | 소비자 | 결과 | 근거 |
| --- | --- | --- | --- | --- | --- |
| N1 | 편집 캔버스 버퍼 크기 ↔ 화면 크기 | `src/render/renderer.ts` | 브라우저 표시 | 통과(해소 유지) | 렌더러 변경 없음, edgeclick 강제 1.25 통과 |
| N2 | 프레임 명령 ↔ 태그 범위 | `src/core/commands.ts` | `src/core/document.ts`, `src/io/project.ts` | 실패(minor, 이전부터) | `qa-int-tags.probe.test.ts` 관찰 테스트 통과(결함 유지) |
| N3 | 패널 초점 ↔ 단축키 | `src/ui/effects-panel.ts` | `src/ui/keymap.ts` | 실패(minor, 이전부터) | `qa-int-r6-n3.mjs`: 초점 SELECT, KeyE 뒤 `pen` |
| N4 | 팔레트 파일 이름 | `src/debug/hook.ts:381` | MCP `palette_save` | 통과(해소) | `Name: hero_run_1` |
| N5 | 정수 좌표 포인터 ↔ 화소 | `src/render/viewport.ts` | `src/ui/canvas-input.ts` | 통과(해소 유지) | edgeclick 4종 |
| N6 | `syncSize` 계약 주석 | `src/render/types.ts` | `src/render/renderer.ts` | 통과(해소 유지) | 파일 변경 없음 |
| N7 | 실시간 MCP 쓰기 ↔ 사람의 진행 중인 획 | `src/debug/bridge-client.ts` | `src/core/history.ts`, `src/ui/canvas-input.ts` | 통과(해소) | 이전 문제 표, B49 |
| N8 | `autosave_resolve`(실시간) ↔ 파일 액션 대화상자 | `src/mcp/tools-doc.ts` | `src/app/file-actions.ts` | 통과(해소) | 이전 문제 표, B50·B51 |
| N9 | `editor_target {transfer:true}` ↔ 탭의 저장 안 한 작업 | `src/mcp/router.ts` | 탭 문서 | 통과(해소) | 이전 문제 표, B52 |
| N10 | 사람이 연 새 문서 대화상자·열기 선택 창 ↔ 그동안 온 실시간 MCP 편집 | `src/app/file-actions.ts:94-104`(확인을 대화상자 앞에서 한 번만 함) | 실시간 MCP 쓰기(D60: 대화상자는 대기 조건이 아님) | 실패(minor, 새로 찾음) | 문제 목록 1번 |

## 명세 대비 누락

### 개정 6 MVP 기능과 기준이 바뀐 기능

| 기능 | 진입점 | 실행 경로 | 테스트 | 결과 |
| --- | --- | --- | --- | --- |
| F-mcp-live-safety | 실시간 탭 캔버스(사람), MCP 쓰기 도구, `editor_status` `summary.autosave`, `autosave_resolve` | `bridge-client.ts` 대기 줄, `hook.ts` 활성 트랜잭션 거부, `main.ts` `automationDispatch`·`autosaveStatus`·`hideBanner`/`saveNow`, `file-actions.ts` interactive false | `bridge-client.test.ts:599-818`, `hook-mcp.test.ts:678-849`, `file-actions.test.ts:1399-1494`, `app.test.ts:599` 등, `tools-doc.test.ts:780-797`, 브라우저 `r6-run.sh` | 있음 |
| F-mcp-targets(개정 6 기준 2개) | `editor_target {transfer, discard}`, 모든 도구 결과의 `targetSwitched` | `router.ts:195-219`, `:223-306`, `tool-kit.ts:48-95` | `router.test.ts`, `live.test.ts`, `tools-*.test.ts`, `qa-int-r5-switched.probe.test.ts` | 있음 |
| F-mcp-edit(개정 6: 팔레트 중복, 실행 취소 결과 보강) | `palette_edit`, `doc_new {palette}`, `edit_undo`·`edit_redo` | `tools-struct.ts`, `tools-doc.ts` | `tools-struct.test.ts`, `tools-doc.test.ts` | 있음. 실시간 M04 `edit_undo` 결과에 `activeLayerIndex`·`activeFrame`·`selection` 있음 |
| F-mcp-docs(개정 6) | README "Claude Code에서 쓰기(MCP)" 절 | - | `fix-readme-mcp-r6` 수용 기준 | 있음. `8초` 3회, `summary.autosave` 4회, `discard: true` 8회, `targetSwitched` 6회, `edit_undo` 7회, 코드 울타리 10개(짝 맞음) |

### 개정 6 `(브라우저)` 수용 기준 대조(22개)

모두 이번에 직접 실행해 확인했다. 실시간 확인은 5180·5199(지시된 명령 그대로)이고, `fix-app-main-automation` #10만 다른 담당의 5180 탭과 섞이지 않게 5181·5198로 같은 자료를 실행했다.

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| `fix-hook-v3` #8, `fix-tools-draw` #5 (midstroke humanSafe) | 통과 | `runs/midstroke.out` humanSafe `failed` [] |
| `fix-live-busy-transfer` #11, `fix-tools-draw` #6 (midstroke queued) | 통과 | queued `failed` [], `m02NoStaleNotice` true |
| `fix-tools-struct` #6, `fix-tools-read` #5, `fix-tools-file` #4 (midstroke struct·read·file) | 통과 | 세 묶음 `failed` [] |
| `fix-bridge-server-tests` #3 (midstroke 첫 기록 ok) | 통과 | "실시간 연결 대기" `isError` false, `current:"live"` |
| `fix-app-main-automation` #6, `fix-readme-mcp-r6` #3 (midstroke 전체) | 통과 | 종료 코드 0 |
| `fix-mcp-tool-kit` #6 (autosave notice) | 통과 | notice `failed` [], 모든 호출 `target:"live"` |
| `fix-file-actions-quiet` #7·#8 (interactiveKept·bannerWork) | 통과 | 두 묶음 `failed` [] |
| `fix-tools-doc` #9 (autosave toolsDoc) | 통과 | A02 1ms "배너" 문구, B02 결과에 `autosave` |
| `fix-app-main-automation` #7, `fix-readme-mcp-r6` #4 (autosave 전체) | 통과 | 종료 코드 0 |
| `fix-app-main-automation` #8 (개정 5 자료 r5-autosave) | 통과 | `aMs` 257, 대화상자 목록 빈 배열, `#c808f8`, `bannerAfter.hidden` true, A01 1ms |
| `fix-live-busy-transfer` #10 (transfer refused) | 통과 | refused `failed` [] |
| `fix-tools-doc` #10 (transfer discard) | 통과 | discard `failed` [] |
| `fix-app-main-automation` #9, `fix-readme-mcp-r6` #5 (transfer 전체) | 통과 | 종료 코드 0 |
| `fix-app-main-automation` #10 (r5-live 회귀) | 통과 | `summary.failures` 0, `result.pass` true(5181·5198) |

명세 F-mcp-live-safety의 `(브라우저)` 기준 4개도 같은 실행으로 확인했다: 손을 뗀 뒤 실행·실행 취소 한 번이 Claude 화소만 지움(queued), 10초 누름 중 쓰기 약 8초 뒤 실패·읽기 즉시 응답(H01 8007ms, O02 1ms), 기록 없음·깨진 기록에서 2초 안에 대화상자 없이 실패·사람의 [복원]은 대화상자(quiet·interactiveKept), 배너 중 편집이 배너를 닫는 즉시 기록됨(bannerWork).

## 문제 목록 (심각도순, 파일:줄, 고칠 방법)

### 1. minor(새로 찾음) — 사람이 연 새 문서 대화상자·열기 선택 창이 열린 동안 Claude가 한 편집이 확인 없이 지워진다 (N10)

- 재현: `PXE_MCP_PORT=5198 PXE_R6_URL=http://localhost:5181/ bash _workspace/qa-probes/mcp-int/qa-r6-pair.sh _workspace/qa-probes/mcp-int/calls-r6-dialog.json _workspace/qa-probes/browser/qa-int-r6-dialog.mjs r6-dialog`
  1. MCP `doc_new`로 저장됨 상태(`dirty` false)의 16×16 문서를 만든다.
  2. 사람이 메뉴 "새 문서"를 누른다. 저장됨 상태라 확인 없이 크기 대화상자가 열린다.
  3. 대화상자가 열린 동안 MCP `draw_pixel_map`(3×2, `#c808f8`)이 3ms에 성공한다(D60: 대화상자는 브리지 대기 조건이 아니다). 탭 `dirty` true, `undoDepth` 1.
  4. 사람이 Enter로 대화상자를 확인한다.
- 결과(`_workspace/tmp/qa-int-r6/pairs/r6-dialog-browser.json`): 확인 창 없이(`dialogsAfterEnter` []) 문서가 'sprite'로 바뀌고 `dirty` false, `undoDepth` 0, (4,4)가 `#00000000`이다. Claude의 D06 `edit_undo`는 "되돌릴 단계가 없다(undoDepth 0)"로 실패한다. Claude가 받는 결과에는 문서가 바뀌었다는 알림이 없다(`targetSwitched`도 없다. 같은 탭이기 때문이다).
- 원인: `src/app/file-actions.ts:95`·`:103`의 `confirmDiscard`는 대화상자·파일 선택 창을 열기 전에 한 번만 `dirty`를 본다. `:97`(`dialogs.newDocument`)·`:104`(`files.pickText`)를 기다리는 동안 문서가 바뀌어도 다시 확인하지 않는다. 사람만 쓰던 개정 4까지는 대화상자가 열린 동안 문서가 바뀔 수 없었다. 개정 6의 D60은 "대화상자가 열린 동안 Claude가 문서를 바꿔도 사람의 작업이 사라지지 않는다"만 따졌고, 반대 방향(Claude의 작업)은 다루지 않았다. 명세 9절에도 이 경우가 없다.
- 판단: 사람이 문서를 바꾸겠다고 고른 경우에만 생기고 사람의 작업은 잃지 않으므로 minor로 둔다. 다만 `doc_new`·`project_open`·`editor_target` 옮기기에 둔 저장 안 됨 보호(D50, D65)가 이 경로에서는 빠진다.
- 고칠 방법(계약 변경 없이 `src/app/file-actions.ts` 안에서): `newFile`·`openFile`에서 확인 시점의 `store.getState().revision`을 기억하고, 대화상자·파일 선택 창이 값을 돌려준 뒤 revision이 달라졌고 `dirty`이면 `dialogs.confirm`으로 한 번 더 묻는다(문구 예: "대화상자를 연 동안 문서가 바뀌었습니다(Claude 편집 포함). 그래도 새 문서를 만들까요?"). 취소하면 `fail(CANCELLED)`. `file-actions.test.ts`에 `dialogs.newDocument`가 끝나기 전에 `dispatchCore`로 문서를 바꾸는 시험을 더한다.

### 2. minor(이전부터) — 태그가 있는 문서에서 프레임을 지우거나 옮기면 저장한 파일을 다시 열 수 없다 (N2)

- `src/core/commands.ts:276-317`. `qa-int-tags.probe.test.ts` 관찰 테스트가 그대로 통과한다. 태그 편집은 "다음" 단계 기능이라 MVP 화면에서는 태그를 만들 수 없지만, 태그가 든 프로젝트 파일을 열면 생긴다.
- 고칠 방법: 프레임 삭제·이동 명령이 태그 `from`·`to`를 함께 조정하고, 범위가 비면 태그를 지운다.

### 3. minor(이전부터) — 효과 패널 select를 조작한 뒤 초점이 남아 단축키가 동작하지 않는다 (N3)

- `src/ui/effects-panel.ts:176`(select 생성), `src/ui/keymap.ts:49`(SELECT를 입력칸으로 봄). `qa-int-r6-n3.mjs`: 초점 SELECT, KeyE 뒤 도구 `pen`.
- 고칠 방법: select의 `change` 뒤 레이어·타임라인 패널(개정 3 `fix-panel-focus`)과 같은 방식으로 초점을 해제한다.

## 참고(결함 아님)

1. 항목 검증 때 남은 minor(`_workspace/02_build_status.json`의 개정 6 항목 `minor`)는 다시 적지 않았다: `src/main.ts:177` `saveNow` 조건이 계약 주석의 "dirty면"보다 좁음(실행 결과 기록 손실은 없음, bannerWork 통과), `r6-check.mjs` notice 묶음이 `target` live를 보지 않음(이번 실행은 모든 호출이 live), `src/mcp/router.ts:80` 탭 번호와 실제 대상이 닫히는 순간 어긋날 수 있음(재현 안 함), `src/mcp/tools-struct.ts:95` 조사 고정, README 133행의 대기 조작 목록에 지우개·채우기·스포이트 누름이 빠짐.
2. 이전 확인 자료 가운데 기대값이 옛 동작인 것: `debug-hook-mcp-midstroke.probe.test.ts`(옛 ok true 단언, 지금은 의도대로 ok false), `qa-int-r5-midstroke.mjs`(D70), `qa-int-r5-transfer.mjs`(거부 뒤 브라우저 쪽 시간 초과). 셋 다 판정에서 옛 기대값을 쓰지 않았다.
3. 검토 환경: 5180 개발 서버로 연 탭은 모두 5199 브리지에 붙는다. 이번에 5199로 실행한 `qa-int-r5-transfer` 재실행에서 호환 탭 2개(번호 1·2)가 붙었고, 라우터는 규칙대로 가장 최근 탭을 골랐다. 여러 검토 담당이 같은 시각에 5180 탭을 열면 MCP 호출이 다른 담당의 탭으로 갈 수 있다. 제품 결함은 아니다(여러 탭 고르기는 다음 단계 기능 F-mcp-multi-tab). 병렬 검토에서는 `PXE_MCP_PORT`를 바꾼 개발 서버(예: 5181·5198)를 쓰는 편이 안전하다. 이번 `r6-run.sh` 세 종류의 결과는 모든 호출의 대상 문서 이름(r6-mid, r6-phaseA 등)이 내 시나리오의 것이라 섞이지 않았다.

```json
[
  {
    "id": "N10",
    "status": "new",
    "severity": "minor",
    "file": "src/app/file-actions.ts",
    "line": 95,
    "problem": "사람이 저장됨 상태에서 '새 문서' 대화상자(또는 열기 파일 선택 창)를 연 동안 실시간 MCP 편집이 오면(D60: 대화상자는 브리지 대기 조건이 아님), 사람이 확인할 때 저장 안 됨 확인 없이 문서가 바뀌어 Claude의 편집이 사라지고 실행 취소로도 돌아오지 않는다. confirmDiscard(95·103행)가 대화상자(97행)·파일 선택(104행) 전에 한 번만 dirty를 본다. qa-int-r6-dialog.mjs: whileOpen dirty true·(4,4) #c808f8 → Enter 뒤 확인 창 없음, 'sprite', dirty false, undoDepth 0, (4,4) #00000000, D06 edit_undo '되돌릴 단계가 없다'. Claude 결과에는 문서가 바뀌었다는 알림이 없다.",
    "fix_hint": "newFile·openFile에서 확인 시점의 revision을 기억하고, dialogs.newDocument·files.pickText가 돌아온 뒤 revision이 달라졌고 dirty이면 dialogs.confirm으로 한 번 더 묻는다(취소하면 fail(CANCELLED)). 계약 변경은 필요 없다. file-actions.test.ts에 newDocument 대기 중 dispatchCore로 문서를 바꾸는 시험을 더한다."
  },
  {
    "id": "N2",
    "status": "carried",
    "severity": "minor",
    "file": "src/core/commands.ts",
    "line": 276,
    "problem": "이전부터. 태그가 있는 문서에서 프레임을 지우거나 옮기면 저장한 파일을 다시 열 수 없다(qa-int-tags.probe.test.ts 관찰 테스트 통과, 결함 유지).",
    "fix_hint": "프레임 삭제·이동 명령이 태그 from·to를 함께 조정하고, 범위가 비면 태그를 지운다."
  },
  {
    "id": "N3",
    "status": "carried",
    "severity": "minor",
    "file": "src/ui/effects-panel.ts",
    "line": 176,
    "problem": "이전부터. 효과 패널 select를 조작한 뒤 초점이 SELECT에 남아 keymap.ts:49 규칙으로 단축키가 무시된다(qa-int-r6-n3.mjs: KeyE 뒤 도구 pen).",
    "fix_hint": "select의 change 뒤 fix-panel-focus와 같은 방식으로 초점을 해제한다."
  }
]
```
