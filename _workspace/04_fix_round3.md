# 결함 수정 3회차 (개정 5 검증 결과)

작성: 2026-10-28, 메인

## 3단계 결과 요약

| 검토 | 통과 | 실패 | 미확인 | blocker·major |
| --- | --- | --- | --- | --- |
| 통합 검증(`03_qa_integration.md`) | 경계 B1~B48 중 47, 스킬 경계 10/10, 브라우저 기준 4/4, MVP 6/6 | B42(minor), N7·N8(major), N9·N2·N3·N4(minor) | 0 | major 2 |
| 브라우저 UX 검토(`03_reviewer_ux_report.md`) | P1~P7, S1~9, U1~U6, 내보내기, 연결 표시 레이아웃 | 0 | 0 | 없음(minor 4, 모두 이전부터) |
| MCP 검토(`03_reviewer_mcp_report.md`) | M1~M4, S1~9, E1~E7, L1~L6 (17개) | 0 | 0 | 없음(minor 4) |

## 수정 대상(major)

| ID | 문제 | 의심 파일 | 처리 |
| --- | --- | --- | --- |
| N7 | 실시간 대상에서 사람이 획을 긋는 도중 MCP 그리기가 오면 사람의 획이 경고 없이 사라지고 실행 취소로도 돌아오지 않는다 | `src/debug/bridge-client.ts:99`, `src/debug/pixel-map.ts:156` | 계약(`BridgeClientDeps`) 변경 필요 → 1단계 개정 6 |
| N8 | 실시간 대상에서 기록 없이 `autosave_resolve`를 부르면 탭에 모달 대화상자가 뜨고 MCP는 10초 뒤 틀린 원인("탭이 멈췄다")의 오류를 받는다 | `src/app/file-actions.ts:48-55, 167-176` | 계약(`DebugSummary` 또는 autosave 액션) 변경 필요 → 1단계 개정 6 |

## 개정 6에 함께 넘기는 minor

- 통합 검증: B42(대상 바뀐 첫 호출 실패 시 `targetSwitched` 누락), N9(`editor_target transfer`가 탭의 저장 안 한 작업을 확인 없이 덮어씀)
- MCP 검토: 이전 호출 알림이 다른 도구 결과에 남음, `palette_edit set` 중복 색 허용, 안내문 보강 3가지(기본 팔레트 8색 포함, 색 교체 전 원본 내보내기, 여러 프레임 `view_image` 권장 인자)
- 구현 중 기록된 계약 지적 28건: `_workspace/tmp/contract-notes-pending.txt`

## 진행

(개정 6 설계·구현 결과를 아래에 적는다)
- 개정 6 설계 완료: 새 웨이브 R6-W1~R6-W3, 수정 항목 12개(전체 웨이브 16, 항목 56). `validate-plan.mjs` 통과. 계약 변경으로 생긴 타입 오류 4건과 테스트 실패 5건은 모두 R6-W1 항목이 고친다.
- 받아들인 지적: N7, N8, B42, N9, N4, MCP 검토 1·3·4번, MCP 검토 2번(결과 필드 보강만), 계약 메모 MCP 관련 전부. 미룬 지적: N2(태그 기능 없음), N3(UI 초점, MCP와 무관), 개정 3에서 미룬 core·render 지적. 근거는 `_workspace/01_architect_contract_decisions.md` 5절.
- 메인 조치: `_workspace/qa-probes/mcp/r6-run.sh`에 잠금(같은 웨이브 병렬 검증이 5199 포트를 동시에 쓰지 않게) 추가.
- 2단계 6회차 워크플로 실행: runId `wf_e7da3c12-872`, 입력 `_workspace/02_workflow_args_r6.json`.
- 6회차 결과(`_workspace/02_workflow_result_r6.json`): 통과 8, 계약 대기 1, 건너뜀 3. 게이트 R6-W1·R6-W2 통과.
  - fix-hook-v3 blocked: 코드 결함이 아니라 검사 자료 기대값 오류. 픽셀 퍼펙트가 기본으로 켜져 있어 사람 획이 9화소가 아니라 8화소다. 메인이 `r6-midstroke.mjs`에서 펜 선택 뒤 픽셀 퍼펙트를 끄고(계획 문구 '9화소'는 그대로 맞음), `qa-probes/mcp/README.md` 설명에 "(픽셀 퍼펙트 끔)"을 붙였다. 다시 실행한 `r6-run.sh midstroke humanSafe` 종료 코드 0, failed [].
  - 메인 조치: `r6-check.mjs` notice 묶음에 `c04Live`(결과 대상이 live) 추가. 브라우저 스크립트가 멈춰 헤드리스로 넘어가도 통과하던 틈(fix-mcp-tool-kit 검증의 minor 지적)을 막는다.
- 2단계 7회차 워크플로 실행(남은 4항목: fix-hook-v3, fix-app-main-automation, fix-tools-doc, fix-readme-mcp-r6): runId `wf_8002c7b9-459`.
- 7회차 결과(`_workspace/02_workflow_result_r7.json`): 통과 4, 게이트 R6-W1~R6-W3 통과. 계획 항목 56개 모두 pass.
- 메인 확인(4단계 4번):
  - `verify.mjs`: 타입 검사 오류 0건, 테스트 48파일 1424개 통과, 빌드 통과.
  - `mcp-session.mjs --list-only --out _workspace/tmp/mcp/fix3`: 연결 성공, 도구 31개.
  - `mcp-coverage.mjs`: 오류 0건, 경고 0건. 훅 함수 18/19, 제외 hover.set·pixelToClient.
  - `r6-run.sh midstroke|autosave|transfer`: 세 종류 모두 종료 코드 0, 묶음 13개 모두 통과(결과 `_workspace/tmp/mcp/r6-final-*.json`).
- 3단계 재실행: 통합 검증, 브라우저 검토, MCP 검토(이전 보고서 `_workspace/tmp/r5-reports/`).

## 재검증 결과(개정 6 뒤 3단계)

| 검토 | 결과 |
| --- | --- |
| 통합 검증 | B1~B52 52/52, 스킬 경계 10/10, N1~N10 중 7 통과·3 실패(N2·N3·N10 minor), 개정 6 `(브라우저)` 기준 22/22. N7·N8·B42·N9·N4 해소 |
| 브라우저 UX 검토 | 모든 점검 통과(개정 6 확인 R6-1~R6-9 포함), 이전 minor 4건 재현, 새 결함 없음. 사람용 대화상자 흐름 회귀 없음 |
| MCP 검토 | M1~M4, E1~E7, L1~L8 19개 통과, 이전 minor 4건 해소, 새 minor 1건(선택 영역 밖 draw_stroke 원인 문구) |

blocker·major가 없어 4단계 반복을 마친다. 세 담당이 브리지 5199를 함께 써 탭이 다른 담당 서버에 붙은 시간이 있었고, 각 담당이 다른 포트로 다시 확인해 판정했다. 이 문제는 오케스트레이터 3단계 포트 쌍 규칙으로 하네스에 반영했다.
