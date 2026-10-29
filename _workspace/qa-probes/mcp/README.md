# 개정 5 MCP 검사 자료

설계 담당이 만든 검사 자료다. 계획 항목 `app-main-mcp-bridge`, `mcp-server`의 `(브라우저)` 수용 기준이 쓴다.

## r5-live.json (MCP 실시간 연결 L1\~L5)

개발 서버가 5180에 떠 있어야 한다(`npm run dev -- --port 5180`). 프로젝트 루트에서 실행한다.

```bash
M=.claude/skills/pixel-mcp-review/scripts
node $M/mcp-session.mjs --calls _workspace/qa-probes/mcp/r5-live.json --out _workspace/tmp/mcp/r5-live > _workspace/tmp/mcp/r5-live.log 2>&1 &
sleep 1
node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/r5-live-browser.mjs --url http://localhost:5180/ > _workspace/tmp/mcp/r5-live-browser.json
wait
```

판정:

- `_workspace/tmp/mcp/r5-live/session.json`의 `summary.failures`가 0이다.
- 4번 기록(`L3 …`)의 텍스트에 `#080808`이 있다(브라우저가 8초에 칠한 화소).
- 7번 기록(`L5 auto 상태 확인`)의 `current`가 `headless`이고 `reason`에 탭이 없다는 설명이 있다. 8번은 `isError`이고 문구에 `npm run dev`가 있다.
- `_workspace/tmp/mcp/r5-live-browser.json`의 `result.pass`가 true이고 `console_errors`·`page_errors`가 빈 배열이다.

## 개정 6 검사(r6-midstroke, r6-autosave, r6-transfer)

설계 담당이 만든 검사 자료다. 개정 6 계획 항목(R6-W1\~W3)의 `(브라우저)` 수용 기준과 통합 검증이 쓴다. 통합 검증 N7·N8·N9의 재현 자료(`_workspace/qa-probes/browser/qa-int-r5-midstroke.mjs`, `qa-int-r5-autosave.mjs`, `qa-int-r5-transfer.mjs`)와 같은 조작을 하고, 판정 값을 묶음별로 낸다.

| 종류 | 브라우저 쪽 | MCP 쪽 | 재현하는 결함 | 걸리는 시간 |
| --- | --- | --- | --- | --- |
| midstroke | `browser/r6-midstroke.mjs` | `mcp/r6-midstroke.json` | N7: 사람이 펜을 누른 채 긋는 동안 온 `draw_pixel_map`이 사람 획을 지움 | 약 35초 |
| autosave | `browser/r6-autosave.mjs` | `mcp/r6-autosave.json` | N8: 기록 없음·깨진 기록에서 `autosave_resolve`가 오류 대화상자를 띄우고 10초 시간 초과 | 약 45초 |
| transfer | `browser/r6-transfer.mjs` | `mcp/r6-transfer.json` | N9: `editor_target {transfer: true}`가 사람이 그린 탭 문서를 확인 없이 덮어씀 | 약 20초 |

### 실행

개발 서버가 5180에 떠 있고(`npm run dev -- --port 5180`), 127.0.0.1:5199를 쓰는 다른 MCP 서버가 없어야 한다. 프로젝트 루트에서 실행한다.

```bash
bash _workspace/qa-probes/mcp/r6-run.sh midstroke            # 모든 묶음
bash _workspace/qa-probes/mcp/r6-run.sh midstroke humanSafe  # 한 묶음만 판정
```

`r6-run.sh`는 MCP 세션(`mcp-session.mjs`)을 백그라운드로 띄우고 1초 뒤 브라우저 탭(`headless-run.mjs`)을 연 다음, 둘이 끝나면 `r6-check.mjs`로 판정한다. 종료 코드 0이 통과다. 결과는 `_workspace/tmp/mcp/r6/` 아래 `{종류}/session.json`, `{종류}-browser.json`, `{종류}.log`에 남는다. 세 종류는 같은 브리지 포트를 쓰므로 한 번에 하나씩 실행한다.

### 묶음과 성립 시점

"성립 시점"은 그 묶음이 통과하려면 끝나 있어야 하는 계획 항목이다. 항목 검증 때 아직 끝나지 않은 항목이 필요한 묶음은 코드 경로로 확인하고, R6-W2가 끝난 뒤(통합 검증) 실행한다. "개정 6 전"은 설계 때 지금 코드(계약만 바꾼 상태)로 실행한 결과다(`_workspace/tmp/mcp/r6-dry/`).

| 종류 | 묶음 | 확인하는 것 | 성립 시점 | 개정 6 전 |
| --- | --- | --- | --- | --- |
| midstroke | humanSafe | 획 도중 요청 뒤에도 사람 획 9화소(픽셀 퍼펙트 끔)가 남음, 10초 누르는 동안 온 요청이 칠하지 않고 '그리는 중' 문구로 실패(서버 시간 초과 문구 아님) | fix-hook-v3 | 실패(사람 획이 사라짐) |
| midstroke | queued | 획 도중 요청이 손을 뗀 뒤 실행(응답 1초 이상), undoDepth 2, 실행 취소 한 번이 MCP 화소만 지움, 10초 누를 때 약 8초(7\~9.8초) 뒤 실패, 결과 notice null | fix-live-busy-transfer, fix-app-main-automation, fix-mcp-tool-kit | 실패 |
| midstroke | struct | `palette_edit set` 중복 색 제거와 `skippedDuplicates` 1 | fix-tools-struct | 실패 |
| midstroke | read | `read_pixel_map`·`pixel_read`가 실시간 탭에서 동작 | 없음(회귀 확인) | 통과 |
| midstroke | file | `export_png`가 실시간 탭 문서를 프로젝트 폴더 안에 씀 | 없음(회귀 확인) | 통과 |
| autosave | interactiveKept | 화면 배너 [복원]이 깨진 기록에 오류 대화상자를 띄우고 배너를 남김, [버리기]로 닫힘, MCP 기록 복원 | 없음(회귀 확인) | 통과 |
| autosave | quiet | 훅 `run({type: 'autosave.restore'})`와 MCP `autosave_resolve`가 대화상자 없이 2초 안에 실패, 깨진 기록 뒤 배너 유지 | fix-file-actions-quiet, fix-app-main-automation | 실패(대화상자, 10초 시간 초과) |
| autosave | status | `editor_status`의 `summary.autosave`가 배너 상태와 같음 | fix-hook-v3, fix-app-main-automation | 실패 |
| autosave | bannerWork | 배너가 떠 있는 동안 MCP가 그린 작업이 버리기 직후 기록됨 | fix-file-actions-quiet, fix-app-main-automation | 실패 |
| autosave | notice | 탭 알림과 앞 호출 알림이 뒤 `draw_pixel_map` 결과 `notice`에 붙지 않음 | fix-mcp-tool-kit, fix-hook-v3 | 실패 |
| autosave | toolsDoc | 배너가 없으면 `autosave_resolve`가 '배너' 문구로 실패, 복원 결과에 `autosave` | fix-tools-doc, fix-app-main-automation | 실패 |
| transfer | refused | 탭이 dirty면 discard 없는 옮기기를 거부하고 모드가 headless로 남음, 탭 문서 그대로 | fix-live-busy-transfer | 실패(덮어씀) |
| transfer | discard | `discard: true`면 옮기고 탭이 dirty로 남음 | fix-live-busy-transfer, fix-hook-v3, fix-tools-doc | 실패(옮긴 뒤 dirty false) |

### 개정 5 재현 자료를 그대로 다시 실행할 때

- `qa-int-r5-autosave.mjs` + `mcp-int/calls-autosave.json`: 고친 뒤에도 그대로 실행할 수 있다. 판정은 계획 항목 `fix-app-main-automation`의 `(브라우저)` 기준(결과 `aMs` 5000 미만, 대화상자 목록이 모두 빈 배열, 복원 화소 `#c808f8`)을 쓴다.
- `qa-int-r5-midstroke.mjs` + `mcp-int/calls-midstroke.json`: 브라우저 쪽이 버튼을 누른 채 MCP 화소가 칠해지기를 20초 동안 기다린다. 고친 뒤에는 손을 뗄 때까지 MCP 요청이 실행되지 않으므로(의도한 동작) 이 스크립트는 시간 초과로 끝난다. 같은 조작을 하는 `r6-midstroke`로 대신한다(아키텍처 결정 D70).
- `qa-int-r5-transfer.mjs` + `mcp-int/calls-transfer.json`: 고친 뒤에는 T08(`transfer: true`)이 거부되어 세션이 실패로 기록되고 탭 문서가 그대로 남는다. 판정은 `r6-transfer`로 한다.
