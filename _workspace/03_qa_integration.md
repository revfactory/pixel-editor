# 통합 검증 결과

- 검증: qa-inspector, 2026-10-14
- 대상: 계획 개정 3(`_workspace/01_architect_plan.json`, 28개 항목 모두 통과 상태)
- 이전 통합 검증 보고서: 없음(첫 통합 검증)
- 확인용 파일: 브라우저 시나리오 `_workspace/qa-probes/browser/qa-int-*.mjs` 12개, Node 확인용 테스트 `_workspace/qa-probes/qa-int-boundaries.probe.test.ts`, `_workspace/qa-probes/qa-int-tags.probe.test.ts`, 실행 결과 JSON `_workspace/tmp/qa-int/`

## 요약

| 구분 | 통과 | 실패 | 미확인 |
| --- | --- | --- | --- |
| 실행 검사(타입 검사·테스트·빌드) | 3 | 0 | 0 |
| 모듈 경계(아키텍처 B1~B37 37개 + 새로 확인한 경계 4개) | 37 | 4 | 0 |
| 스킬 필수 경계 8개 | 8 | 0 | 0 |
| 명세 MVP 기능 25개(UI 진입점·액션·테스트) | 25 | 0 | 0 |
| 계획의 `(브라우저)` 수용 기준 53개 | 53 | 0 | 0 |

새로 찾은 문제는 4건이다. blocker 0건, major 1건, minor 3건이다.

**출시 판단: major 1건을 고친 뒤 출시한다.** 셀 데이터, 내보낸 PNG·JSON, 프로젝트 파일, 자동 저장, 실행 취소 단위, 클릭 좌표는 모두 통과했다. 남은 major는 화면 배율 125%(Windows 디스플레이 배율 설정에서 고를 수 있는 값)에서 편집 캔버스의 문서 한 행이 다른 행보다 1 장치 화소 낮게 그려지는 표시 결함이다. 데이터에는 영향이 없지만 `pixel-art-domain` 1절 "화면 확대는 정수 배율" 규칙을 어기고, 고치는 범위가 `src/render/renderer.ts` 두 줄이라 출시 전에 고치는 편이 맞다.

- 개정 3에서 고친 지적 6건(외곽선 잘림 수, io 파일 이름, 미리보기 dpr, 패널 초점, 내보내기 Enter·Phaser 안내, markDirty)은 모두 실제로 고쳐졌다.
- `02_contract_notes_r2.md`의 계약 지적 7건도 모두 해결됐다.
- UX 검토 보고서(`_workspace/03_reviewer_ux_report.md`)의 minor 6건 중 1건(효과 패널 select 초점)은 이번 문제 N3와 같은 증상이다. 나머지 5건은 이 보고서에서 다시 세지 않는다.

## 실행 검사 결과

`node .claude/skills/editor-qa/scripts/verify.mjs --json` 출력(`_workspace/tmp/qa-int/verify.json`):

| 단계 | 결과 | 출력 |
| --- | --- | --- |
| 타입 검사 | 통과 | `"ok": true, "error_count": 0` |
| 전체 테스트 | 통과 | `Test Files  32 passed (32)`, `Tests  976 passed (976)` |
| 빌드 | 통과 | `✓ 77 modules transformed.`, `dist/assets/index-B2UyECDy.js 195.81 kB` |

- 배포 빌드에 디버그 훅이 없다: `grep -c "__pxe" dist/assets/*.js` 결과 `0`, 소스 맵에서도 `0`.
- 확인용 테스트: `npx vitest run _workspace/qa-probes/qa-int-boundaries.probe.test.ts` 12개 통과, `qa-int-tags.probe.test.ts` 2개 통과(문제 N2를 관찰하는 테스트).

브라우저 확인은 직접 띄운 개발 서버(5181 포트, 확인 뒤 종료)에서 했다. 실행 경로는 두 가지다.

- `headless-run.mjs`: Playwright 화면 흉내(deviceScaleFactor)
- `qa-int-forcedsf-run.mjs`: Chrome을 `--force-device-scale-factor`로 띄워 실제 고배율 화면처럼 레이아웃하게 한 실행

| 시나리오 | 결과 | 다루는 경계 |
| --- | --- | --- |
| qa-int-core.mjs(1280×800, dpr 1) | 41/41 | B5·B10·B15·B16·B17·B18·B20·B23·B27·B32 |
| qa-int-core.mjs(강제 배율 1.25) | 40/41 | 실패 1건은 확인 절차의 시점 문제(캡처 해제는 다음 포인터 이벤트 때 처리됨)였고, qa-int-lostcapture.mjs로 따로 확인해 통과 |
| qa-int-files.mjs | 21/22 | B13·B21~B28·B36. 실패 1건은 문제 N4 |
| qa-int-autosave.mjs | 12/12 | B13·B14·B29 |
| qa-int-ui.mjs | 24/25 | B9·B12·B14·B35, 패널 초점, 대화상자, 미리보기, 효과. 실패 1건은 문제 N3 |
| qa-int-misc.mjs | 9/9 | 화면 맞춤 줌, 512×512 채우기, 디버그 훅 데이터 함수, 타임라인·미리보기 버튼 |
| qa-int-grid.mjs | 3/3 | 격자 표시 조건, 그리기 뒤 미리보기·상태 표시줄 갱신, 창 크기 변경 |
| qa-int-undo-dom.mjs | 1/1 | 변경 7종과 메뉴 막대 실행 취소·다시 실행 각 7회 뒤 패널 DOM이 문서와 같은지 |
| qa-int-clicks.mjs(강제 배율 1.25·1.5) | 통과 | 줌 12·16·24에서 화소 중심·경계 0.5 css px 안쪽 클릭 |
| qa-int-dpr.mjs, qa-int-dpr-v.mjs | 문제 N1 | 화면 캡처에서 화소 폭·높이 측정 |

모든 실행에서 콘솔 오류 0건, 페이지 오류 0건, 브라우저 기본 대화상자 호출 0건이었다.

## 모듈 경계 대조 (표)

### 아키텍처 6절 경계

| # | 경계 | 결과 | 근거 |
| --- | --- | --- | --- |
| B1 | 색 문자열 ↔ RGBA | 통과 | 확인용 테스트 B1 3개: toHex는 소문자, 알파 255면 6자리·아니면 8자리이고 대문자도 parseHex로 되돌아온다. 프로젝트 팔레트가 toHex 형식으로 왕복한다. `.hex` 줄은 palette-files.ts:58에서 `#`을 붙여 colorApi.parseHex로 읽는다. 브라우저 B1-1: 주 색 입력 `#08F8F8`은 `#08f8f8`, `zz`는 `aria-invalid="true"`이고 색은 그대로 |
| B2 | 셀 버퍼 연산 | 통과 | B23-4: 배율 2 PNG의 모든 화소가 원본 (floor(X/2), floor(Y/2))와 같다(불일치 0). B5-9: 이동 도구가 불투명 화소만 덮어써 (9,7)로 옮기고 (5,5)는 투명 |
| B3 | 문서 모델 | 통과 | U7: 레이어 행 순서가 `doc.layers`를 뒤집은 순서(0번이 맨 아래). 불러오기는 validate를 거친다(project.ts:285). 태그 범위는 아래 N2 |
| B4 | 레이어 합성 | 통과 | B15-1·B15-2: 화면 화소가 compositeFrame 결과와 같고 숨긴 레이어가 빠진다. B23-3: 시트 PNG 칸이 합성 결과와 모두 같고 숨긴 레이어 색 화소 0. B20-1: 셀 해시 그대로 |
| B5 | 도구 → 히스토리 | 통과 | 아래 필수 경계 표 참고 |
| B6 | 히스토리 → 저장소 | 통과 | D1: 변경 7종, 실행 취소 7회, 다시 실행 7회 뒤 모두 레이어 행·프레임 칸·활성 프레임·실행 취소 버튼 상태가 문서와 같다. U7: 실행 취소로 레이어가 사라져도 활성 레이어가 유효 |
| B7 | 명령 생성 → 액션 | 통과 | M6: 마지막 프레임 삭제는 ok false이고 프레임 1개 유지. U5: 이미 있는 색 추가는 ok true와 알림 "이미 팔레트에 있는 색입니다". B10: 같은 색 채우기는 기록 없음 |
| B8 | 외곽선·색 교체 → 범위 적용 | 통과 | U15: 검정 외곽선은 모두 원래 투명이었고 실루엣과 4방향으로 맞닿으며, 시안은 검정 바깥에만 있다. U16: 범위 '전체' 색 교체 뒤 다른 색 화소 수 그대로. U17: 선택 영역이 있어도 잘림 수가 합산된다 |
| B9 | 래스터 → 도구 | 통과 | U25: 대칭 켜고 펜 끌기 → 좌우 비대칭 화소 0, 실행 취소 한 번에 모두 사라짐, 축 세로선 표시(화면 색 14,218,219). pen.ts:128-132가 down에서 mirrorAxis2와 PlotOptions를 정한다 |
| B10 | 채우기 → 도구 | 통과 | B10: 채우기 한 번 = undoDepth +1, 같은 자리 다시 채우기는 기록 없음. M3: 512×512 연속 채우기가 오류 없이 262144화소를 칠한다 |
| B11 | 액션 처리 | 통과 | actions.ts:889-893의 never 검사, :897-904 try/catch. 확인용 테스트: 단축키 표의 CoreAction이 모두 "알 수 없는 액션"이 되지 않는다 |
| B12 | 디스패처 | 통과 | 확인용 테스트: FILE_ACTION_TYPES가 FileAction 9종과 같다. dispatcher.ts:26-27. U2: 화면의 data-action 값이 모두 Action type |
| B13 | 파일 액션 | 통과 | B25-2: 높은 버전 파일은 오류 대화상자를 보이고 문서 그대로. B27-3: 취소 버튼에서 Enter는 내려받기 없이 닫힘. C7·C8·C12: 저장 안 된 변경이 있으면 새 문서·열기 전에 DOM 확인 대화상자 |
| B14 | 저장소 → 패널·렌더 | 통과 | D1, G2(그리면 미리보기 캔버스와 상태 표시줄 좌표 갱신), C6(markDirty 뒤 메뉴 막대 `*`). 메뉴 막대는 `state.dirty`를 쓴다(shell.ts:288). 패널에 store.set·history 직접 호출 0건(grep) |
| B15 | 문서 → 렌더러 | 통과 | 아래 필수 경계 표 참고. 표시 배율 문제는 N1 |
| B16 | 입력 → 화소 좌표 | 통과 | 아래 필수 경계 표 참고 |
| B17 | 줌 단계 | 통과 | 확인용 테스트: ZOOM_LEVELS 12개 × 두 방향에서 actions와 viewport.stepZoom 결과가 같고, 키보드 줌의 pan은 round(pan × z'/z). B17-1·B17-2 |
| B18 | 단축키 → 액션 | 통과 | 아래 필수 경계 표 참고. 패널 초점 문제는 N3 |
| B19 | 도구 등록부 | 통과 | 확인용 테스트: tool.select 단축키가 가리키는 도구가 모두 등록부에 있고 tool.id가 키와 같다. TOOL_IDS 9개 모두 단축키가 있다. U1: data-tool 버튼 9개 |
| B20 | 어니언 스킨 | 통과 | B20-1: 켜면 이전 프레임 자리가 빨강 틴트로 보이고 두 프레임 셀 해시 그대로. onion.ts:63-66이 먼 프레임부터 넣고 범위 밖 프레임을 건너뛴다 |
| B21 | PNG | 통과 | B21-1: 내려받은 시트 PNG가 8비트·4채널이고 청크는 IHDR·IDAT·IEND뿐. 반투명 RGB 보존은 png.test.ts:186, project.test.ts:183 |
| B22 | base64 | 통과 | B24-3: UI로 내려받은 시트 PNG 바이트와 `__pxe.exportSheet` base64를 디코딩한 바이트가 같다. M4: saveProject → loadProject 왕복 해시 같음 |
| B23 | 문서 → 내보내기 | 통과 | 아래 필수 경계 표 참고 |
| B24 | 내보내기 → 사용처 | 통과 | B24-2: 대화상자 결과 크기 "96 × 32" = 실제 PNG = meta.size. B24-5: 배율 2 표시 "64 × 64" = 실제 64×64 |
| B25 | 저장 ↔ 불러오기 | 통과 | 아래 필수 경계 표 참고. 태그가 있는 문서는 N2 |
| B26 | 팔레트 파일 | 통과 | B26-1: `.gpl` 저장 → 불러오기에서 순서·RGB 같음, 알파 `#12345780`은 `#123457`, 알림 "팔레트 17색을 불러왔습니다(건너뛴 중복 0개, 잘못된 줄 0개)". B26-2: 불러오기가 실행 취소 한 단계 |
| B27 | 대화상자 | 통과 | B27-1: 대화상자가 열린 동안 E가 도구를 바꾸지 않고 Esc로 닫힘. B24-1·B24-4: 첫 초점이 select인 상태에서 Enter로 내보내기. U23: 취소 버튼 → false, 대화상자 요소 제거 |
| B28 | 브라우저 파일 | 통과 | 내려받은 파일 이름 7종 확인(hero_run_1-sheet.png·.json, hero_run_1.png, hero_run_1@2x.png, hero_run_1.pxe.json, hero_run_1.hex·.gpl). MIME은 코드 근거: browser-files.ts:16, export.ts:22-23, file-actions.ts:18-19 |
| B29 | 자동 저장 | 통과 | C2: 그린 직후에는 기록 없고 1초 뒤 생김. C3: 획을 누르고 있는 1.5초 동안 기록이 바뀌지 않음. C5: 배너 중 그리고 2초 뒤에도 기록 그대로. C10: 변경 직후 새로 고침해도 pagehide flush로 마지막 획이 남음 |
| B30 | 화면 영역 | 통과 | A1: 영역 id 6개를 찾았고, 1280×800에서 `scrollWidth 1280 = clientWidth 1280`, 캔버스 영역이 가장 넓다 |
| B31 | 미리보기 재생 위치 | 통과 | U12: 6프레임·100ms 재생에서 `summary().preview.frame`이 0,1,2,3,4,5,0 순서. U13: 재생 중 activeFrame·셀 해시 그대로 |
| B32 | 디버그 훅 | 통과 | main.ts:443과 :451이 같은 tools·toolContext를 넘긴다. B32-1: `run({type:'file.exportPng'})`는 ok false와 대신 쓸 함수 이름. M4: loadPalette·loadProject가 ok true. 배포 빌드에 `__pxe` 0회 |
| B33 | 공통 스타일 이름 | 통과 | CSS·TS의 `var(--pxe-…)` 18종이 모두 UI_THEME_VARS 키. CSS 안 `--pxe-` 정의 0건. shell.css에 UI_CLASSES 11종 선택자가 모두 있다. A2: body에서 `--pxe-accent`가 `#08f8f8` |
| B34 | 캔버스 공통 색 | 통과 | renderer.ts:197-201과 preview-panel.ts:340-343이 같은 CANVAS_COLORS와 같은 무늬 규칙(칸 x+y가 홀수면 B)을 쓴다 |
| B35 | 자동화용 속성·요소 id | 통과 | U2(data-action), U9(data-frame 0~5), A3(pxe-canvas), U10(pxe-preview-canvas) |
| B36 | 파일 이름 줄기 | 통과 | B36-1·2·3: 이름 `hero/run:1`의 파일 이름·meta.image·frames[].filename이 모두 `hero_run_1`을 쓰고 화면의 문서 이름은 그대로. file-actions에 옛 baseName 없음(file-actions.ts:156) |
| B37 | 미리보기 CSS 크기 | 통과 | 강제 배율 1.25·1.5·1.75에서 미리보기 화소 폭이 고르다(2·4·4 장치 화소, 비율 1.0000000149·2.0000000596·2.000000089). dpr 1·2 흉내에서는 비율 1·2. Playwright 화면 흉내 1.25·1.5에서는 0.99976·1.99988이고 마지막 열이 1 장치 화소 어긋난다. 항목 검증 때와 같은 결과이고, 실제 고배율 실행에서는 나타나지 않아 흉내 방식의 한계로 판단했다 |

### 이번에 새로 확인한 경계

| # | 경계 | 생산자 | 소비자 | 결과 | 근거 |
| --- | --- | --- | --- | --- | --- |
| N1 | 편집 캔버스 버퍼 크기 ↔ 화면 크기 | src/render/renderer.ts:224-235(syncSize) | src/main.ts:298-303(캔버스 CSS 100%), 브라우저 표시 | 실패(major) | 문제 목록 1번 |
| N2 | 프레임 명령 ↔ 태그 범위 | src/core/commands.ts:276-317 | src/core/document.ts:202(validate), src/io/project.ts:162-175(readTags), src/io/export.ts:140 | 실패(minor) | 문제 목록 2번 |
| N3 | 패널 초점 ↔ 단축키 | src/ui/effects-panel.ts:176(makeSelect) | src/ui/keymap.ts:45-54(isTextInputTarget) | 실패(minor) | 문제 목록 3번 |
| N4 | 팔레트 파일 내용: UI 내보내기 ↔ `__pxe.savePalette` | src/app/file-actions.ts:156-160 | src/debug/hook.ts:350 | 실패(minor) | 문제 목록 4번 |

### 스킬 필수 경계

| 경계 | 결과 | 근거 |
| --- | --- | --- |
| 도구 → 히스토리 | 통과 | B5-1: 대각선 끌기 하나 = undoDepth +1. B5-4: Ctrl+Z 한 번으로 획 전 해시. B5-2: L자 모서리 0, 끊김 없음. B5-3: 부분 알파 화소 0. B5-8: 직선·사각형·타원 끌기에서 지나간 위치의 흔적 0, 한 단계. B5-5: 끌기 도중 Esc → 해시 복원, undoDepth 그대로, 선택 영역 유지. qa-int-lostcapture: 포인터 캡처를 잃으면 다음 이벤트에서 해시 복원, 기록 없음. B5-7: 창 blur → 해시 복원. B5-10: 숨긴 레이어에 그리면 화소 그대로, 경고 알림 |
| 문서 → 렌더러 | 통과 | B15-1: 아래 레이어 빨강 + 위 레이어 파랑(불투명도 0.5)인 화소의 화면 색이 합성 결과와 같다(오차 1 이내). B15-2: 위 레이어를 숨기면 빨강. B15-3: activeFrame 인덱스대로 그린다. B20-1: 어니언 스킨이 셀을 바꾸지 않는다. 표시 배율 결함은 N1 |
| 입력 → 화소 좌표 | 통과 | B16-1: (0,0)·(31,31)·(15,7) 중심 클릭이 그 화소만 바꾼다. B16-2: 경계 0.5 css px 안쪽 네 곳에서 hover = 칠해진 칸. 강제 배율 1.25·1.5, 줌 12·16·24, 팬 (7,−5)에서도 6개 화소 × 3지점 모두 통과. viewport.ts:63-71이 장치/CSS 비율과 Math.floor를 쓰고, hook.ts:276-282가 같은 metrics·layout 식을 쓴다 |
| 단축키 → 도구·액션 | 통과 | B18-3: 단축키 표 전부(B E G I L U ⇧U M V X, =, ⇧=, 숫자패드 ±, -, , . ← →, Enter, Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y, Ctrl+A, Ctrl+D, Esc, Delete, Backspace, Ctrl+', F3, Shift+N, Alt+N, Ctrl+S, Ctrl+O)가 해당 동작을 한다. B18-4: key가 `ㄷ`·`˜`·`ㅠ`여도 code로 판정. B18-5: 입력칸에서 b·e는 도구를 바꾸지 않는다. B18-1·2: Alt만 누르면 스포이트, Alt+Shift는 펜. 확인용 테스트: findConflicts 결과 [] |
| UI → 상태 저장소 | 통과 | U1~U9, U14, U23, D1. 모든 버튼의 data-action이 Action type이고, 패널은 알림을 받아 다시 그린다 |
| 문서 → 내보내기 | 통과 | B23-1: 어니언 스킨을 켠 상태 PNG에 어니언 없음. B23-3: 숨긴 레이어 제외. B23-4: 배율 적용. B23-2: JSON 프레임 좌표가 PNG 안이고 duration이 프레임 시간(100·120·100)과 같다 |
| 저장 → 불러오기 | 통과 | B25-1: 저장 → 새 문서 → 열기에서 이름 `hero/run:1`·크기·레이어 3개(id·이름·보이기·불투명도)·프레임 3개(id·시간)·팔레트 17색·셀 해시 9개가 같다. C6: 자동 저장 복원 해시 같음. 태그가 든 문서는 N2 |
| 색 문자열 ↔ RGBA | 통과 | B1 행과 같음 |

### 이미 기록된 지적의 해결 여부

| 지적(출처) | 상태 | 확인 근거 |
| --- | --- | --- |
| outline.ts:121 선택 영역이 있으면 잘림 수 0(02_contract_notes_r2.md, core-fill-outline·core-actions) | 해결 | outline.ts:115-138이 띠 위치에서 clip 검사를 하지 않는다. U17: (0,0) + Ctrl+A + 바깥쪽 4이웃 → warn "외곽선 2화소가 캔버스 밖으로 잘렸습니다" |
| history.ts:214 빈 기록 undo가 획을 취소하고 알리지 않음(core-foundation) | 해결 | actions.ts:191-197 cancelStroke가 notifyLivePixels를 부르고 :900에서 ENDS_STROKE 액션 앞에 실행. 계약 주석 types.ts:205-210 보완 |
| StoreChange.keys 주석(core-commands-store) | 해결 | types.ts:422-427 문구 개정. 소비자(메뉴 막대)는 state.dirty를 쓴다 |
| export.ts:127 Phaser createFromAseprite 프레임 키(io-export) | 해결 | 안내를 generateFrameNames로 변경(export-dialog.ts:52-57). B27-2: 대화상자에 "프레임 이름: hero_run_1 0.png ~ hero_run_1 2.png" |
| export.ts:45 이름의 경로·예약 문자(io-export) | 해결 | filename.ts. B36-1·2·3 |
| actions.ts:729 clip으로 선택 영역 전달 시 잘림 경고 없음(core-actions) | 해결 | 첫 행과 같음 |
| preview-panel.ts:344 정수가 아닌 dpr에서 미리보기 소수 배율(ui-preview-effects) | 해결 | B37 행 |
| 패널 초점(fix-panel-focus) | 해결 | U18: 슬라이더 끌기 뒤 → 는 다음 프레임, 불투명도·undoDepth 그대로. U19: 체크박스 클릭 뒤 Space에 다시 토글되지 않음. U20: Tab 초점이면 → 가 불투명도 +1%. U21: 어니언 select 변경 뒤 B → pen |
| 내보내기 Enter·Phaser 안내(fix-dialogs-enter-phaser) | 해결 | B24-1(시트 Enter → 파일 2개), B24-4(PNG Enter → 파일 1개), B27-3(취소 버튼 Enter → 취소) |
| markDirty(fix-store-mark-dirty) | 해결 | C6: 복원 뒤 `*`, dirty true, undoDepth 0. C7·C8: 이어서 새 문서·열기에서 확인 대화상자 |

항목 검증 때 남긴 minor 가운데 아직 열려 있는 것(새 문제로 세지 않음):

- renderer.ts:176 어니언 캐시: 획 도중 단축키가 막혀 있어(main.ts:444 isBusy) UI에서 재현할 경로가 없다.
- actions.ts:414 구독자 예외: main.ts:397-403이 패널 예외를 잡아 UI에서 재현할 경로가 없다.
- canvas-input.ts:44 휠 판정기: dpr 2 실제 마우스에서 두 칸에 한 단계.
- eyedropper.ts:17 반투명 색 집기: 설계 확인 필요.
- select.ts:94 사각 선택 커서 미리보기: UX 1번과 같음.
- main.ts:155 배너 중 작업이 [버리기] 뒤 바로 탭을 닫으면 사라짐.
- file-actions.ts:167 배너 중 그린 작업을 [복원]이 확인 없이 바꿈.
- types.ts:18 Chrome이 바꾸는 파일 이름 문자가 계약 목록보다 넓음.
- layers-panel.ts:132 select를 값 변경 없이 닫으면 초점이 남음.

## 명세 대비 누락

### MVP 기능별 진입점·액션·테스트

| 기능 | UI 진입점 | 액션·명령 | 테스트 |
| --- | --- | --- | --- |
| F-new-document | 메뉴 막대 "새 문서"(shell.ts:131), 새 문서 대화상자 | file.new → document.new(file-actions.ts:71, actions.ts:373) | actions.test.ts, file-actions.test.ts, dialogs.test.ts, 브라우저 U23·M1 |
| F-view | 휠, + / -, Space·가운데 버튼 끌기, 메뉴 막대 격자·−·+, Ctrl+' | view.zoomIn·zoomOut·set·toggleGrid | viewport.test.ts, input.test.ts, 브라우저 B16-4~6·B17·G1·M2 |
| F-pen-eraser | 툴바 펜·지우개, B·E, 크기 1~4, 픽셀 퍼펙트 | pen.ts 트랜잭션 | paint.test.ts, raster.test.ts, 브라우저 B5-1~4 |
| F-fill | 툴바 채우기, G, 연속·전역 | bucket.ts | fill.test.ts, paint.test.ts, 브라우저 B10·M3 |
| F-shapes | 툴바 직선·사각형·타원, L·U·⇧U, 도형 채우기 | shapes.ts | shapes.test.ts, raster.test.ts, 브라우저 B5-8 |
| F-eyedropper | 툴바 스포이트, I, Alt만 누름 | eyedropper.ts → color.setPrimary·setSecondary | paint.test.ts, input.test.ts, 브라우저 B18-1·2 |
| F-selection | M·V, Ctrl+A·Ctrl+D·Esc, Delete·Backspace | select.ts, selection.* | select.test.ts, actions.test.ts, 브라우저 B18-3·B5-9 |
| F-symmetry | 툴바 "좌우 대칭"(toolbar.ts:197) | toolOptions.set | raster.test.ts, paint.test.ts, shapes.test.ts, 브라우저 U25 |
| F-palette | 팔레트 패널 추가·삭제·←·→·불러오기·.hex 저장·.gpl 저장 | palette.add·remove·move·import·export | palette-panel.test.ts, palette-files.test.ts, file-actions.test.ts, 브라우저 U5·U6·B26 |
| F-colors | 색 패널 견본·hex 입력, X, 팔레트 견본 왼쪽·오른쪽 클릭 | color.setPrimary·setSecondary·swap | palette-panel.test.ts, actions.test.ts, 브라우저 B1-1·U4 |
| F-layers | 레이어 패널 추가·삭제·위로·아래로·이름·보이기·불투명도, Shift+N | layer.* | commands.test.ts, timeline-panel.test.ts, 브라우저 U7·U8·U18~20 |
| F-frames | 타임라인 추가·복제·삭제·←·→·시간, , . ← →, Alt+N | frame.* | commands.test.ts, timeline-panel.test.ts, 브라우저 U9·M5·M6 |
| F-onion | 타임라인 어니언 체크박스·이전·다음 장 수, F3 | onion.toggle·set | onion.test.ts, 브라우저 B20-1·U21 |
| F-preview | 미리보기 패널 재생·1x·2x·4x·배경 견본·hex, Enter | preview.* | preview-effects.test.ts, 브라우저 U10~U13·M7·M8 |
| F-outline | 효과 패널 위치·이웃·색·범위·"외곽선 적용" | outline.apply | outline.test.ts, effects.test.ts, 브라우저 U14·U15·U17 |
| F-color-replace | 효과 패널 바꿀 색·새 색·범위·적용 | colorReplace.apply | outline.test.ts, effects.test.ts, 브라우저 U16 |
| F-undo | 메뉴 막대 실행 취소·다시 실행, Ctrl+Z·Ctrl+Shift+Z·Ctrl+Y | edit.undo·redo | history.test.ts, actions.test.ts, 브라우저 D1 |
| F-shortcuts | DEFAULT_KEYMAP, canvas-input | keymap.ts, canvas-input.ts | input.test.ts, 브라우저 B18 |
| F-export-png | 메뉴 막대 "PNG 내보내기" | file.exportPng | export.test.ts, png.test.ts, dialogs.test.ts, 브라우저 B24-4·5 |
| F-export-sheet | 메뉴 막대 "시트 내보내기" | file.exportSheet | export.test.ts, dialogs.test.ts, 브라우저 B23·B24 |
| F-project-file | 메뉴 막대 저장·열기, Ctrl+S·Ctrl+O | file.save·open | project.test.ts, file-actions.test.ts, 브라우저 B25 |
| F-autosave | 복원 배너 [복원]·[버리기] | autosave.restore·discard | file-actions.test.ts, app.test.ts, 브라우저 C1~C11 |
| F-status | 상태 표시줄 | 저장소 알림 | shell.test.ts, 브라우저 U3·G2 |
| F-app-shell | main.ts 조립 | - | app.test.ts, 브라우저 A1 |
| F-debug-hook | `window.__pxe`(개발 모드) | debug/hook.ts | hook.test.ts, 브라우저 B32-1·M4 |

UI 진입점·액션·테스트가 빠진 MVP 기능은 없다. 참고로 `document.rename`과 `palette.update` 액션에는 UI 진입점이 없다. 하지만 명세 수용 기준이 이 동작을 요구하지 않으므로 문제로 세지 않는다. 문서 이름은 새 문서 대화상자의 이름 칸으로 정한다.

### `(브라우저)` 수용 기준 대조

"QA"는 이번 통합 검증 실행(근거 id는 `_workspace/tmp/qa-int/*.json`의 항목 이름), "UX"는 `_workspace/03_reviewer_ux_report.md`다.

| 기준 | 결과 | 근거 |
| --- | --- | --- |
| render-canvas#5 | 확인 | QA A3, G3(창 크기 3가지), UX P1 |
| render-canvas#6 | 확인 | QA qa-int-dpr: 문서 화소 하나가 줌만큼의 장치 화소(16·24·32)로 고르게 그려짐(가로 31칸). 줌 8 자체는 G1 표본(8열 중 경계 1열)으로 확인 |
| render-canvas#7 | 확인 | QA G1: 줌 8 끔·줌 3 켬에서 격자선 없음, 줌 4·8 켬에서 있음 |
| render-canvas#8 | 확인 | QA B20-1, UX 시나리오 6단계 |
| ui-shell#3 | 확인 | QA U1 |
| ui-shell#4 | 확인 | QA U2 |
| ui-shell#5 | 확인 | QA U3, UX U2·U3 |
| ui-shell#6 | 확인 | QA A1 |
| ui-shell#9 | 확인 | QA A2 |
| ui-color-palette#2 | 확인 | QA B1-1 |
| ui-color-palette#3 | 확인 | QA U4 |
| ui-color-palette#4 | 확인 | QA U5 |
| ui-color-palette#5 | 확인 | QA U6 |
| ui-layers-timeline#3 | 확인 | QA U7 |
| ui-layers-timeline#4 | 확인 | QA U8 |
| ui-layers-timeline#5 | 확인 | QA U9 |
| ui-layers-timeline#6 | 확인 | QA U9 |
| ui-dialogs#3 | 확인 | QA U23(취소 → false, 확인 → true, 요소 제거), C7(Esc → 취소), B27-1(열린 동안 단축키 무시) |
| ui-dialogs#4 | 확인 | QA U23 |
| ui-dialogs#5 | 확인 | QA B27-3, M9 |
| ui-dialogs#6 | 확인 | QA U24 |
| ui-preview-effects#2 | 확인 | QA U10 |
| ui-preview-effects#3 | 확인 | QA U11 |
| ui-preview-effects#4 | 확인 | QA U12, UX 시나리오 7단계 |
| ui-preview-effects#5 | 확인 | QA U13 |
| ui-preview-effects#6 | 확인 | QA U14 |
| ui-input#6 | 확인 | QA B18-5, UX U1 |
| ui-input#7 | 확인 | QA B16-1, qa-int-clicks, UX P3 |
| ui-input#8 | 확인 | QA B16-2, qa-int-clicks, UX P4 |
| ui-input#9 | 확인 | QA B16-4, B17-1 |
| ui-input#10 | 확인 | QA B18-1 |
| ui-input#11 | 확인 | QA B5-5 |
| ui-input#12 | 확인 | QA B16-3 |
| ui-input#16 | 확인 | QA B18-3(Alt+N), B18-4 |
| fix-outline-clipped#6 | 확인 | QA U17 |
| fix-preview-dpr#7 | 확인 | QA qa-int-dpr: dpr 1 비율 1, dpr 2 비율 2, 열 폭 2·4로 고름 |
| fix-preview-dpr#8 | 확인(대체 경로) | 강제 배율 1.25 실행에서 비율 1.0000000149, 열 폭 2로 고름. 브라우저 확대 메뉴(Ctrl+=)는 헤드리스에서 조작할 수 없어 강제 배율로 대신했다 |
| fix-panel-focus#4 | 확인 | QA U18, UX U1 |
| fix-panel-focus#5 | 확인 | QA U19 |
| fix-panel-focus#6 | 확인 | QA U21 |
| fix-panel-focus#7 | 확인 | QA U20 |
| fix-dialogs-enter-phaser#5 | 확인 | QA B24-4 |
| fix-dialogs-enter-phaser#6 | 확인 | QA B24-1 |
| fix-dialogs-enter-phaser#7 | 확인 | QA B27-3 |
| app-main#4 | 확인 | QA A0, 모든 실행 콘솔 오류 0 |
| app-main#5 | 확인 | QA A1, U1~U24에서 각 패널 요소 조작 |
| app-main#6 | 확인 | QA G2 |
| app-main#7 | 확인 | QA G3, UX P1 |
| app-main#8 | 확인 | QA C4 |
| app-main#9 | 확인 | QA C5 |
| app-main#10 | 확인 | QA C6·C9. 기준 문구의 "revision이 바뀐다"는 세션마다 revision을 0부터 세어 같은 값이 나올 수 있어 savedAt으로 판정했다(app-main 항목의 기존 minor) |
| app-main#11 | 확인 | QA C11 |
| app-main#12 | 확인 | QA C1·C2 |

## 문제 목록 (심각도순, 파일:줄, 고칠 방법)

### 1. major — 화면 배율 125%에서 편집 캔버스 한 행이 1 장치 화소 낮게 그려진다 (N1)

- 담당 항목: render-canvas(src/render/renderer.ts). 조립 쪽 관련 파일은 app-main(src/main.ts:298-303)
- 위치: src/render/renderer.ts:227-228

  ```ts
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  ```

- 원인: `clientHeight`는 CSS 크기를 정수로 반올림한 값이다. 캔버스 영역 높이가 553.8 css px일 때 `clientHeight`는 554이고, 554 × 1.25 = 692.5가 반올림되어 버퍼 높이가 693이 된다. 브라우저가 실제로 그리는 장치 화소 높이(devicePixelContentBoxSize)는 692다. 그래서 693행 버퍼가 692.25 장치 화소에 맞춰 축소되고, 문서 한 행이 빠진다. 입력 좌표는 같은 비율로 계산되므로 클릭은 정확하다(강제 배율 1.25 클릭 검사 통과). 하지만 화면에 보이는 화소 크기가 고르지 않아 `pixel-art-domain` 1절 "화면 확대는 정수 배율" 규칙과 아키텍처 7절(D5)의 "모든 화소가 같은 크기로 그려진다"를 어긴다.
- 재현:
  1. 개발 서버를 띄운다.
  2. `node _workspace/qa-probes/browser/qa-int-forcedsf-run.mjs _workspace/qa-probes/browser/qa-int-dpr-v.mjs 1.25 http://localhost:<포트>/`를 실행한다. Chrome `--force-device-scale-factor=1.25`, 창 1280×800, 32×32 문서를 행마다 검정·흰색 줄무늬로 칠하고 격자를 끈 상태다.
  3. 결과 `canvas: {h: 693, cssH: 553.8}`, `zoom 16`, `editCol: {uniform: false, lengths: [16, 15]}`가 나온다. 31행 중 1행이 15 장치 화소다.
  4. 강제 배율 1.5·1.75와 dpr 1에서는 고르다. Playwright 화면 흉내(deviceScaleFactor 1.25)에서는 레이아웃이 달라 재현되지 않는다. UX 검토가 이 문제를 보지 못한 이유도 이것이다.
- 고칠 방법:
  - syncSize에서 `getBoundingClientRect()`의 width·height(metrics()와 같은 값)에 dpr을 곱해 반올림한다.
  - 더 정확하게는 main.ts의 ResizeObserver를 `{ box: 'device-pixel-content-box' }`로 관찰하고 `devicePixelContentBoxSize`를 버퍼 크기로 쓴다.
  - `_workspace/qa-probes/browser/qa-int-dpr-v-fixcheck.mjs`에서 버퍼를 devicePixelContentBoxSize(1100×692)로 맞추면 31행 모두 16 장치 화소가 되는 것을 확인했다.
  - 첫 방법은 계약 문구("CSS 크기 × devicePixelRatio(반올림)") 안에서 고칠 수 있다. 둘째 방법은 계약 Renderer.syncSize 주석을 보완해야 한다.

### 2. minor — 태그가 있는 문서에서 프레임을 지우거나 옮기면 저장한 파일을 다시 열 수 없다 (N2)

- 담당 항목: core-commands-store. 계약 변경 필요(CommandsApi의 프레임 명령 주석에 태그 처리 규칙이 없다)
- 위치: src/core/commands.ts:276-295(removeFrame), :297-317(moveFrame). 두 명령 모두 `doc.tags`를 고치지 않는다.
- 결과:
  - 태그 구간 0~2인 3프레임 문서에서 프레임 하나를 지우면 `doc.tags`의 `to: 2`가 그대로 남는다.
  - `documentApi.validate`가 위반을 낸다(document.ts:202).
  - serialize한 파일을 `projectApi.parse`가 "태그 … 프레임 범위를 벗어납니다"로 거부한다.
  - 같은 문서가 자동 저장되면 [복원]도 실패한다.
  - 시트 JSON `frameTags`는 없는 프레임 2를 가리킨다.
- 재현: `npx vitest run _workspace/qa-probes/qa-int-tags.probe.test.ts`("프레임을 하나 지운 뒤 저장한 파일을 다시 열면 실패한다(관찰)" 통과). MVP UI는 태그를 만들지 않으므로, 태그가 든 프로젝트 파일(직접 편집했거나 태그 기능이 생긴 뒤의 파일)을 열었을 때만 생긴다.
- 고칠 방법:
  - removeFrame·moveFrame·addFrame·duplicateFrame의 apply에서 태그 from·to를 프레임 인덱스 변화에 맞춰 옮기고 revert에서 원래 값으로 되돌린다.
  - 지운 프레임만 덮던 태그는 삭제하고 revert에서 다시 넣는다.
  - 태그 기능(F-tags) 전에 계약 주석에 규칙을 정한다.

### 3. minor — 효과 패널 select를 마우스로 바꾼 뒤 단축키가 동작하지 않는다 (N3, UX 문제 2번과 같은 증상)

- 담당 항목: ui-preview-effects(src/ui/effects-panel.ts는 fix-preview-dpr도 소유)
- 위치: src/ui/effects-panel.ts:176(makeSelect). 외곽선 위치 :261, 이웃 :272, 외곽선 범위 :286, 색 교체 범위 :306. 이 파일에는 초점을 푸는 코드가 없다(grep `blur`·`releaseFocus` 결과 0건).
- 결과: select에 초점이 남는다. keymap.ts:49가 SELECT를 입력 요소로 보므로 B·E·→·Enter·Ctrl+Z가 모두 무시된다. 같은 증상을 fix-panel-focus가 레이어·타임라인 패널에서 고쳤지만 효과 패널은 대상이 아니었다.
- 재현: qa-int-ui.mjs U22. 지우개 도구에서 `select[name="outline-placement"]`에 pointerdown → 값 'inside' → change(키 입력 없음) 뒤 KeyB를 누르면 `{effKept: true, tool: "eraser"}`가 나온다. 같은 절차를 어니언 장 수 select에 하면(U21) 초점이 풀리고 tool이 pen이 된다.
- 고칠 방법: makeSelect가 만드는 select마다 layers-panel.ts:213의 `releaseFocusAfterPointer(select, { commit: 'change', waitForCommitInside: true })`를 붙인다. timeline-panel.ts:369-370과 같은 방식이다.

### 4. minor — UI로 내보낸 .gpl과 `__pxe.savePalette('gpl')`의 `Name:` 줄이 다르다 (N4)

- 담당 항목: debug-hook(같은 결과를 내도록 맞출 쪽). 기준을 반대로 정하면 app-file-actions
- 위치: src/debug/hook.ts:350 `paletteFilesApi.format(doc.palette, format, doc.name)`. src/app/file-actions.ts:160은 `fileNameApi.stem(doc.name)`을 넘긴다.
- 결과: 문서 이름이 `hero/run:1`이면 UI 파일은 `Name: hero_run_1`, 디버그 훅은 `Name: hero/run:1`이다. 디버그 훅 머리말(hook.ts:2-3)이 약속한 "자동화가 확인한 결과가 사용자가 만든 결과와 같다"가 이 함수에서 깨진다. 팔레트 색 값은 같다.
- 재현: qa-int-files.mjs B26-0. 확인용 테스트 qa-int-boundaries "B36 … Name: 값이 … 다르다(관찰)"
- 고칠 방법: hook.ts:350에서 `fileNameApi.stem(doc.name)`을 넘긴다. 또는 계약 PaletteFilesApi.format 주석에 name이 "문서 이름"인지 "파일 이름 줄기"인지 적고 두 곳을 맞춘다.

```json
[
  {
    "id": "N1",
    "severity": "major",
    "item_id": "render-canvas",
    "boundary": "편집 캔버스 버퍼 크기 ↔ 화면 크기(renderer.syncSize ↔ main.ts 캔버스 CSS 100%)",
    "file": "src/render/renderer.ts",
    "line": 227,
    "related_files": ["src/main.ts:298-303", "src/main.ts:419-430"],
    "problem": "syncSize가 정수로 반올림된 clientWidth·clientHeight에 dpr을 곱해 버퍼 크기를 정한다. 화면 배율 1.25, 캔버스 높이 553.8 css px에서 버퍼 693행이 실제 장치 화소 692.25에 맞춰 축소되어 문서 한 행이 15 장치 화소로 그려진다(줌 16). 화면 확대 정수 배율 규칙 위반. 입력 좌표와 데이터는 정상",
    "repro": "개발 서버 실행 뒤 node _workspace/qa-probes/browser/qa-int-forcedsf-run.mjs _workspace/qa-probes/browser/qa-int-dpr-v.mjs 1.25 http://localhost:<포트>/ → canvas.h 693, cssH 553.8, editCol lengths [16,15]. Playwright deviceScaleFactor 흉내에서는 재현되지 않음",
    "fix_hint": "버퍼 크기를 getBoundingClientRect() 크기 × dpr 반올림으로 정하거나, ResizeObserver의 device-pixel-content-box(devicePixelContentBoxSize)를 쓴다. qa-int-dpr-v-fixcheck.mjs에서 1100×692로 맞추면 31행 모두 16 장치 화소. 둘째 방법은 계약 Renderer.syncSize 주석 보완 필요"
  },
  {
    "id": "N2",
    "severity": "minor",
    "item_id": "core-commands-store",
    "boundary": "프레임 명령 ↔ 태그 범위(commands.ts ↔ document.validate·project.parse·export.sheet)",
    "file": "src/core/commands.ts",
    "line": 276,
    "related_files": ["src/core/commands.ts:297-317", "src/core/document.ts:202", "src/io/project.ts:162-175", "src/io/export.ts:140"],
    "problem": "계약 변경 필요. removeFrame·moveFrame이 doc.tags를 고치지 않아, 태그가 든 문서에서 프레임을 지우면 태그가 범위를 벗어나고 저장한 프로젝트 파일과 자동 저장 기록을 다시 열 수 없다. 시트 JSON frameTags도 없는 프레임을 가리킨다. MVP UI는 태그를 만들지 않아 태그가 든 파일을 열었을 때만 생긴다",
    "repro": "npx vitest run _workspace/qa-probes/qa-int-tags.probe.test.ts (태그 0~2, 3프레임 → frame.remove index 2 → serialize → parse ok false)",
    "fix_hint": "프레임 추가·복제·삭제·이동 명령의 apply에서 태그 from·to를 인덱스 변화에 맞춰 옮기고 revert에서 되돌린다. 지운 프레임만 덮던 태그는 삭제 후 revert에서 복원. CommandsApi 주석에 태그 규칙 추가"
  },
  {
    "id": "N3",
    "severity": "minor",
    "item_id": "ui-preview-effects",
    "boundary": "패널 초점 ↔ 단축키(effects-panel select ↔ keymap.isTextInputTarget)",
    "file": "src/ui/effects-panel.ts",
    "line": 176,
    "related_files": ["src/ui/effects-panel.ts:261", "src/ui/effects-panel.ts:272", "src/ui/effects-panel.ts:286", "src/ui/effects-panel.ts:306", "src/ui/keymap.ts:49"],
    "problem": "외곽선 위치·이웃·범위, 색 교체 범위 select를 마우스로 바꾼 뒤 초점이 남아 B·E·→·Enter·Ctrl+Z 단축키가 모두 무시된다. fix-panel-focus가 레이어·타임라인에서 고친 것과 같은 증상(UX 검토 문제 2번)",
    "repro": "qa-int-ui.mjs U22: 지우개 도구, select[name=outline-placement]에 pointerdown → 값 inside → change 뒤 KeyB → tool eraser 유지, document.activeElement가 select",
    "fix_hint": "makeSelect가 만드는 select에 layers-panel.ts:213 releaseFocusAfterPointer(select, { commit: 'change', waitForCommitInside: true })를 붙인다(timeline-panel.ts:369-370과 같은 방식)"
  },
  {
    "id": "N4",
    "severity": "minor",
    "item_id": "debug-hook",
    "boundary": "팔레트 파일 내용: UI 내보내기(file-actions) ↔ __pxe.savePalette(hook)",
    "file": "src/debug/hook.ts",
    "line": 350,
    "related_files": ["src/app/file-actions.ts:156-160"],
    "problem": "UI는 .gpl Name:에 파일 이름 줄기(hero_run_1)를, 디버그 훅은 문서 이름(hero/run:1)을 넣어 같은 문서의 팔레트 파일 텍스트가 다르다. 색 값은 같다",
    "repro": "qa-int-files.mjs B26-0(문서 이름 hero/run:1에서 UI .gpl 저장 내용과 __pxe.savePalette('gpl') 비교), 확인용 테스트 qa-int-boundaries 'B36 … Name: 값이 … 다르다(관찰)'",
    "fix_hint": "hook.ts:350에서 fileNameApi.stem(doc.name)을 넘기거나, 계약 PaletteFilesApi.format의 name 뜻을 정해 두 곳을 맞춘다"
  }
]
```

## 재검증(수정 1회차 뒤)

- 검증: qa-inspector, 2026-10-14
- 대상: 수정 1회차(`_workspace/04_fix_round1.md`). 이전 보고서를 쓴 뒤(14:19) 바뀐 소스는 `src/render/renderer.ts`와 `src/render/onion.test.ts` 두 파일뿐이다(`find src -newer _workspace/03_qa_integration.md` 결과).
- 개발 서버: 메인이 띄운 5180 포트를 그대로 썼고 종료하지 않았다. 서버가 새 코드를 내보내는지 `curl http://localhost:5180/src/render/renderer.ts`에서 `deviceCanvasSize`가 나오는 것으로 확인했다.
- 결과 파일: `_workspace/tmp/qa-int/r1/`(시나리오별 JSON, 실행 스크립트 `run-chain.sh`, 비교 스크립트 `compare.mjs`, 변이 검사 `mut/run.sh`, 재검증 전 보고서 사본 `03_qa_integration.before-r1.md`). 이전 내려받기 파일은 `_workspace/tmp/qa-int/dl-r0/`로 옮겨 두었다.
- 새로 만든 확인용 시나리오(`_workspace/qa-probes/browser/`): `qa-int-r1-resize.mjs`, `qa-int-r1-sweep.mjs`, `qa-int-r1-sweep-zoom.mjs`, `qa-int-r1-edgeclick.mjs`, `qa-int-r1-edgeclick-z1.mjs`

### 재검증 요약

| 구분 | 결과 |
| --- | --- |
| N1 재현 | 재현되지 않는다. 강제 배율 1.25·1.5·1.75·2 모두 문서 31행의 높이가 줌과 같다 |
| 기존 시나리오 재실행(dpr 1, 강제 배율 1.25) | 통과 수가 이전과 같거나 늘었다. 실패는 이미 기록된 N3(U22)와 N4(B26-0)뿐이다 |
| 창 크기 변경(배율 3가지 × 창 7가지 = 21건) | 21건 모두 버퍼 크기가 브라우저가 그리는 장치 화소 크기와 같고, 보간이 꺼져 있다 |
| 회귀 테스트 변이 검사 | 변이 7개를 모두 잡았다 |
| `verify.mjs` | 타입 검사·테스트(982개)·빌드 모두 통과 |
| 새 문제 | major 1건(N5, 수정 전부터 있던 결함), minor 1건(N6, 계약 주석 문구) |

**출시 판단: N5를 고친 뒤 출시한다.**

- N1은 고쳐졌고, 이번 수정이 깨뜨린 경계는 없다.
- 하지만 장치 화소 한 줄 단위로 포인터 위치와 화면을 대조하는 검사를 새로 하면서, 수정 전부터 있던 major 결함 N5를 찾았다.
- N5 증상: dpr 1, 창 1280×800에서 정수 좌표에 마우스를 두면 문서 화소의 맨 윗줄 장치 화소를 가리킬 때 그 위 화소가 칠해진다. 줌 16에서는 화소마다 16줄 중 1줄, 줌 2에서는 2줄 중 1줄에서 생기고, 줌 1에서는 모든 클릭이 한 행 위를 칠한다.
- N5는 N1 수정이 만든 결함이 아니다. 수정 전 버퍼 크기를 페이지 안에서 흉내 내어 같은 측정을 해도 dpr 1·1.5·1.75·2에서 결과가 같았다. 배율 1.25에서는 N1 수정 뒤 행 방향 불일치가 7건에서 0건으로 줄었다.
- 이전 통합 검증에서 이 결함을 놓친 이유: 화소 중심과 경계에서 0.5 CSS 화소 안쪽만 클릭했다. 어긋남이 0.5 장치 화소보다 작아서 그 검사로는 드러나지 않았다.

### 이전 문제 해결 여부

| 문제 | 심각도 | 상태 | 근거 |
| --- | --- | --- | --- |
| N1 편집 캔버스 한 행이 1 장치 화소 낮게 그려짐 | major | 해결 | 아래 1절 |
| N2 태그 범위 | minor | 다시 조사하지 않음(지시) | `qa-int-tags.probe.test.ts` 관찰 테스트 2개가 그대로 통과한다(결함 그대로) |
| N3 효과 패널 select 초점 | minor | 다시 조사하지 않음(지시) | U22가 dpr 1·1.25에서 이전과 같은 결과로 실패: `{"effKept":true,"tool":"eraser","placement":"inside"}` |
| N4 `.gpl` `Name:` 줄 | minor | 다시 조사하지 않음(지시) | B26-0이 dpr 1·1.25에서 이전과 같은 결과로 실패: UI `Name: hero_run_1`, 훅 `Name: hero/run:1` |
| 항목 검증 때 남긴 minor 9건 | minor | 다시 조사하지 않음(지시) | - |
| 수정 기록이 남긴 점: 캔버스 크기는 그대로이고 위치만 소수 CSS 화소만큼 바뀌면 다시 맞추지 않음(main.ts:419-430) | - | 미확인 | 위치만 바뀌는 UI 경로를 찾지 못했다. 창 크기 변경 21건에서는 모두 버퍼와 장치 화소 크기가 같았다 |

### 1. N1 재현 확인

`node _workspace/qa-probes/browser/qa-int-forcedsf-run.mjs _workspace/qa-probes/browser/qa-int-dpr-v.mjs <배율> http://localhost:5180/` 결과(`_workspace/tmp/qa-int/r1/forcedsf-v-<배율>.json`). 문서는 32×32, 행마다 검정·흰색 줄무늬이고 격자를 끈 상태다.

| 배율 | 캔버스 위치·CSS 높이 | 버퍼(수정 전) | 버퍼(수정 뒤) | 줌 | 행 높이(수정 전) | 행 높이(수정 뒤) | 콘솔 오류 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1.25 | top 38.8, 553.8 | 1100×693 | 1100×692 | 16 | 16·15(31행 중 1행이 15) | 31행 모두 16 | 0 |
| 1.5 | top 38.667, 554.208 | 1320×831 | 1320×831 | 16 | 31행 모두 16 | 31행 모두 16 | 0 |
| 1.75 | top 38.571, 554.491 | 1540×970 | 1540×970 | 24 | 측정 없음(qa-int-dpr.mjs 14행은 모두 24) | 31행 모두 24 | 0 |
| 2 | top 39, 552.211 | 측정 없음 | 1760×1104 | 24 | 측정 없음 | 31행 모두 24 | 0 |

- 수정 담당이 보고한 버퍼 크기(1100×692, 1320×831, 1540×970, 1760×1104)와 같다.
- 미리보기 비율도 이전과 같다: 1.25에서 1.0000000149, 1.5에서 2.0000000596, 1.75에서 2.000000089, 2에서 2.
- `qa-int-dpr-v.mjs`는 가로 줄무늬만 칠하므로 `editRow`(열 폭)는 비어 있는 것이 정상이다. 열 폭은 `qa-int-dpr.mjs`와 2-2절의 창 크기 변경 검사로 확인했다.

### 2. 다른 경계에 준 영향

#### 2-1. 기존 시나리오 재실행

dpr 1은 `headless-run.mjs --width 1280 --height 800 --dpr 1`, 강제 배율은 `qa-int-forcedsf-run.mjs`로 실행했다. 이전 결과는 `_workspace/tmp/qa-int/*.json`, 이번 결과는 `_workspace/tmp/qa-int/r1/<시나리오>-<dpr1|f배율>.json`이다. 이전에 강제 배율로 실행하지 않은 시나리오는 이전 dpr 1 결과와 비교했다.

| 시나리오 | dpr 1(이전 → 이번) | 강제 배율 1.25(이전 → 이번) | 달라진 점 |
| --- | --- | --- | --- |
| qa-int-core | 41/41 → 41/41 | 40/41 → 41/41 | 1.25에서 B5-6이 통과로 바뀌었다. 이전 실패는 확인 절차의 시점 문제였고 그때도 lostcapture로 따로 통과를 확인한 항목이다. 강제 배율 1.5도 41/41 |
| qa-int-files | 21/22 → 21/22 | 처음 실행 → 21/22 | 실패는 N4(B26-0) |
| qa-int-autosave | 12/12 → 12/12 | 처음 실행 → 12/12 | 기록 시각만 다르다 |
| qa-int-ui | 24/25 → 24/25 | 처음 실행 → 24/25 | 실패는 N3(U22). U12 재생 시각 표본만 다르고 순서는 0~5, 0으로 같다 |
| qa-int-misc | 9/9 → 9/9 | 처음 실행 → 9/9 | 없음 |
| qa-int-grid | 3/3 → 3/3 | 처음 실행 → 3/3 | 강제 배율 실행의 G3는 `page.setViewportSize`가 배율을 1로 되돌려 배율 1.25의 창 크기 변경을 검사하지 못한다. 2-2절 창 크기 변경 검사로 대신했다 |
| qa-int-undo-dom | 1/1 → 1/1 | 처음 실행 → 1/1 | 없음 |
| qa-int-lostcapture | 통과 → 통과 | 처음 실행 → 통과 | 없음 |
| qa-int-clicks | 처음 실행 → 통과 | 통과 → 통과 | 강제 배율 1.5 통과 → 통과, 1.75 처음 실행 → 통과. 줌 3단계 × 화소 6개 × 3지점 |
| qa-int-dpr(가로·세로 줄무늬) | 고름 → 고름 | 고름 → 고름 | 1.25 버퍼 높이 693 → 692. 1.5·1.75도 고름 → 고름 |
| qa-int-dpr-v(행 높이) | 고름 → 고름 | 16·15 → 16 | 1절 |

모든 실행에서 콘솔 오류 0건, 페이지 오류 0건이었다(`r1/*.json` 46개 파일 확인).

강제 배율 1.25 `qa-int-core`에서 판정은 같고 세부 값만 달라진 항목:

- A3: 버퍼 1100×693 → 1100×692. `pixelated`와 `imageSmoothingEnabled false`는 그대로다.
- B16-1: `pixelToClient`가 돌려준 화소 중심 y가 117.115 → 117.228, 513.486 → 514.172로 바뀌었다. `deviceHeight / cssHeight`가 693/553.8에서 692/553.8로 바뀐 결과다. 세 화소 모두 그 화소만 칠해졌다.
- B16-6: 세로 −10 CSS 화소 끌기의 panY 변화가 −13에서 −12로 바뀌었다. 실제 이동량은 12.5 장치 화소이고 두 값 모두 허용 범위(±1) 안이다.
- B15-3, B20-1: 투명 화소 (5,5)의 화면 색이 체커 색 (58,58,70)에서 다른 체커 색 (46,46,56)으로 바뀌었다. 줌 16에서 화소 가운데가 체커 칸(8 장치 화소) 경계에 놓여, 표본이 어느 칸에서 읽히는지가 바뀐 것이다. 판정은 둘 다 통과다.
- U25, G1: 대칭 축과 격자선 표본 위치가 1 장치 화소 옮겨졌다. 판정은 통과다.

#### 2-2. 이번에 새로 한 검사

**창 크기 변경 뒤 다시 그리기**(`qa-int-r1-resize.mjs`, 결과 `r1/resize-f<배율>.json`). 강제 배율 1.25·1.5·1.75에서 CDP `Browser.setWindowBounds`로 창을 1280×800, 1000×700, 1366×768, 1111×777, 1537×865, 920×641, 다시 1280×800으로 바꿨다.

- 21건 모두 `canvas.width·height`가 ResizeObserver `device-pixel-content-box` 크기와 같다. 예: 배율 1.25에서 1000×700 창은 750×567, 1111×777 창은 889×663, 배율 1.75에서 1537×865 창은 1990×1084.
- 21건 모두 `imageSmoothingEnabled`가 false이고 `imageRendering`이 `pixelated`다.
- 열 폭과 행 높이는 20건에서 모두 줌(16)과 같다. 나머지 1건(배율 1.25, 920×641)은 행 높이 표본에 7이 섞였다. 이 창에서는 문서 높이(512 장치 화소)가 캔버스 높이(493)보다 커서 마지막 행이 캔버스 아래 가장자리에서 잘린 것이고, 열 폭은 모두 16이다.
- 화소 중심 클릭((0,0), (31,31), (16,16))은 19건 모두 그 화소만 칠했다. 같은 920×641 경우의 (0,0)·(31,31)은 캔버스 밖이라 hover가 null이었다. 시나리오가 보이지 않는 화소를 건너뛰지 않아 생긴 것이고 결함이 아니다.
- 미리보기 비율은 배율 1.25에서 1.000000, 1.5와 1.75에서 2.000000이고, 화소 폭은 2·4·4 장치 화소로 고르다.

**장치 화소 한 줄마다 포인터와 화면 대조**(`qa-int-r1-sweep.mjs`, `qa-int-r1-sweep-zoom.mjs`). 문서의 행(또는 열)마다 다른 색을 칠하고, 스크린샷에서 장치 화소 줄 B마다 어느 문서 행이 보이는지 읽는다. 그다음 그 줄에 포인터를 두고 hover 화소를 읽어 비교한다. 포인터 위치는 두 가지다. `B / dpr`은 실제 마우스가 정수 장치 화소에서 내는 위치이고, `(B + 0.5) / dpr`은 장치 화소 가운데다. `old`는 수정 전 `syncSize` 식(`Math.round(clientHeight × dpr)`)으로 버퍼 크기를 페이지 안에서 바꾼 뒤 같은 측정을 한 것이다(소스는 바꾸지 않았다). 결과는 아래 N5 표에 정리했다.

**회귀 테스트 변이 검사**(`_workspace/tmp/qa-int/r1/mut/run.sh`). `src`를 복사한 곳에서 `renderer.ts`만 바꾸고 `onion.test.ts`를 실행했다.

| 변이 | 결과 |
| --- | --- |
| M1 크기 전체를 반올림(`round((right − left) × dpr)`) | 잡힘. "627·627·631행" 테스트 실패 |
| M2 1/64 격자 맞춤 없이 가장자리 반올림 | 잡힘. "693이 아니라 692" 테스트 실패 |
| M3 가장자리를 내림 | 잡힘. "627·627·631행" 테스트 실패 |
| M4 높이를 올림 | 잡힘. 4개 실패 |
| M5 크기가 같아도 true 반환 | 잡힘. "693이 아니라 692" 테스트 실패 |
| M6 syncSize에서 `imageSmoothingEnabled = false` 삭제 | 잡힘. 파일 검사 테스트 실패 |
| M7 dpr 무시 | 잡힘. 4개 실패 |

테스트 기대값은 구현과 같은 계산이 아니라 브라우저에서 잰 `device-pixel-content-box` 값이므로 근거로 인정한다.

#### 2-3. 이번 수정과 관련된 경계 판정

| 경계 | 이전 | 이번 | 근거 |
| --- | --- | --- | --- |
| N1 편집 캔버스 버퍼 크기 ↔ 화면 크기 | 실패(major) | 통과 | 1절, 창 크기 변경 21건 |
| B15 / 필수 경계 "문서 → 렌더러" | 통과 | 통과 | core 강제 배율 1.25·1.5 모두 41/41 |
| B16 / 필수 경계 "입력 → 화소 좌표" | 통과 | 실패(major, N5) | 화소 중심과 경계 0.5 CSS 화소 안쪽 클릭은 계속 통과한다. 장치 화소 한 줄 단위 대조에서 실패했다. 이전 판정은 이 검사를 하지 않아 통과로 적었다. N1 수정 전에도 같은 결과다 |
| B37 미리보기 CSS 크기 | 통과 | 통과 | 1절, 창 크기 변경 21건 |
| 확대 보간(render-canvas#5, app-main#7) | 통과 | 통과 | core A3, grid G3(dpr 1), 창 크기 변경 21건 |
| B32 디버그 훅 좌표 | 통과 | 통과 | hook.ts:279가 같은 `renderer.metrics()`를 쓴다. `pixelToClient`로 고른 화소 중심 클릭이 모든 실행에서 그 화소를 칠했다 |

### 3. 변경분과 계약 대조(src/render/types.ts:106)

- 계약 주석: `canvas.width·height를 CSS 크기 × devicePixelRatio(반올림)에 맞춘다.`
- 구현: renderer.ts:69-71 `deviceEdge`는 CSS 좌표 × dpr을 1/64 장치 화소 격자에 맞춘 뒤 반올림한다. renderer.ts:81-90 `deviceCanvasSize`는 오른쪽·아래 가장자리 값에서 왼쪽·위 가장자리 값을 뺀다. renderer.ts:271-277 `syncSize`가 이 값을 쓴다.
- 차이: 캔버스 위치가 정수 장치 화소이면 두 식의 결과가 같다. 위치가 소수이면 1 장치 화소까지 다르다. 예를 들어 onion.test.ts의 "627·627·631행" 테스트에서 top 11.475, CSS 높이 501.15, 배율 1.25이면 주석대로 계산한 값은 round(626.44) = 626이다. 구현은 627이고, 브라우저에서 잰 값도 627이다.
- 판단: 구현이 브라우저와 맞고, 계약 주석의 문구가 부정확하다. 주석의 "CSS 크기"를 "CSS 크기 전체"로 읽으면 구현과 어긋나므로 minor(N6)로 적는다.
- 다른 소비자 영향: `src`에서 버퍼 크기를 "CSS 크기 × dpr"로 다시 계산하는 곳은 없다(`grep devicePixelRatio·clientHeight·clientWidth`). `renderer.metrics()`(renderer.ts:279-289)는 `deviceWidth·deviceHeight`에 `canvas.width·height`를 그대로 넣으므로 CanvasMetrics 주석(types.ts:11-13)과 맞는다.
- 제안 문구(types.ts:106):

  ```ts
  /**
   * canvas.width·height를 브라우저가 캔버스를 그리는 장치 화소 크기에 맞춘다.
   * getBoundingClientRect()의 각 가장자리 × devicePixelRatio를 1/64 장치 화소 격자에 맞춰 반올림하고,
   * 오른쪽 − 왼쪽, 아래 − 위를 크기로 쓴다. 크기 × devicePixelRatio를 한 번에 반올림하면 위치에 따라 1 장치 화소 어긋난다.
   * 크기가 바뀌었으면 true
   */
  ```

### 4. 전체 검사(`verify.mjs`)

`node .claude/skills/editor-qa/scripts/verify.mjs --json` 출력(`_workspace/tmp/qa-int/r1/verify.json`):

| 단계 | 결과 | 출력 |
| --- | --- | --- |
| 타입 검사 | 통과 | `"ok": true, "error_count": 0` |
| 전체 테스트 | 통과 | `Test Files  32 passed (32)`, `Tests  982 passed (982)` |
| 빌드 | 통과 | `✓ 77 modules transformed.`, `dist/assets/index-Daqs2wie.js 196.02 kB` |

- 배포 빌드에 디버그 훅이 없다: `grep -c "__pxe" dist/assets/*.js` 결과 `0`.
- 확인용 테스트 `qa-int-boundaries.probe.test.ts`, `qa-int-tags.probe.test.ts`: `Tests  14 passed (14)`.

### 5. 새 문제

#### N5. major — 정수 좌표 포인터가 문서 화소의 첫 장치 화소 줄에 있으면 위(또는 왼쪽) 화소가 칠해진다

- 담당 항목: render-canvas(`renderer.metrics()`), render-viewport(`clientToPixel`). 계약 변경 필요(CanvasMetrics 주석)
- 위치: src/render/viewport.ts:41-42

  ```ts
  function clientToDevice(client: number, offset: number, s: Scale): number {
    return ((client - offset) * s.device) / s.css;
  ```

  src/render/renderer.ts:279-289 `metrics()`는 `left·top·cssWidth·cssHeight`에 `getBoundingClientRect()` 값을, `deviceWidth·deviceHeight`에 `canvas.width·height`를 넣는다.
- 원인:
  - 브라우저는 버퍼 행 r을 장치 화소 줄 `round(top × dpr) + r`에 1:1로 그린다(N1 수정 뒤 버퍼 크기가 장치 화소 크기와 같다).
  - 입력 쪽은 `(clientY − top) × canvas.height / CSS 높이`로 장치 좌표를 구한다.
  - 두 값은 위 가장자리에서 `round(top × dpr) − top × dpr`만큼, 아래 가장자리에서 `round(bottom × dpr) − bottom × dpr`만큼 다르고, 그 사이는 선형으로 변한다. 차이는 늘 ±0.5 장치 화소 안이다.
  - 차이가 음수이면, 포인터가 정확히 문서 화소의 첫 장치 화소 줄에 있을 때 `Math.floor`가 앞 화소를 고른다.
  - dpr 1, 창 1280×800: top 39, CSS 높이 639.21875, 버퍼 639이다. 계산값이 `(clientY − 39) × 0.99966`이라 실제 장치 줄보다 늘 조금 작다. 그래서 캔버스 맨 위를 뺀 모든 행 경계에서 위 화소가 고른다.
  - 차이가 0에 가까운 축에서는 포인터 좌표의 float32 오차가 같은 결과를 낸다. 예: 배율 1.25 열 방향, left 120(장치 150)에서 장치 열 508의 clientX 406.4가 406.39999로 전달되어 357.99999 → 앞 열.
- 측정(정수 위치 = `B / dpr`, 가운데 = `(B + 0.5) / dpr`):

  | 실행 | 줌 | 행 방향 불일치(정수 위치) | 열 방향 불일치(정수 위치) | 가운데 위치 불일치 | 수정 전 흉내(old) |
  | --- | --- | --- | --- | --- | --- |
  | dpr 1, 1280×800(헤드리스 화면 흉내) | 16 | 행 경계 32곳 중 32곳 | 0 | 0 | 같음 |
  | dpr 1, 1280×800 | 1 | 장치 줄 64줄 중 64줄(모든 행) | 0 | 0 | - |
  | dpr 1, 1280×800 | 2·4·8 | 128줄 중 64줄, 256줄 중 64줄, 512줄 중 64줄 | 0 | 0 | - |
  | 강제 배율 1 | 12 | 32곳 중 32곳 | 0 | 0 | 같음 |
  | 강제 배율 1.25 | 16 | 0 | 32곳 중 5곳 | 0 | 행 7곳 + 가운데 16곳, 열 5곳 |
  | 강제 배율 1.25 | 1·2·4·8 | 0 | 64곳 중 13곳, 13곳, 12곳, 12곳 | 0 | - |
  | 강제 배율 1.5 | 16 | 32곳 중 32곳 | 0 | 0 | 같음 |
  | 강제 배율 1.5 | 1·2·4·8 | 64곳 중 64곳(각 줌) | 0 | 0 | - |
  | 강제 배율 1.75 | 24 | 0 | 32곳 중 25곳 | 0 | 같음 |
  | 강제 배율 2 | 24 | 32곳 중 32곳 | 0 | 0 | 같음 |

  결과 파일: `r1/sweep-<dpr1|f배율>.json`, `r1/sweepzoom-<dpr1|f1.25|f1.5>.json`. 모든 경우 hover 화소와 칠해지는 화소는 같다(B16-2). 가운데 위치는 모든 배율에서 0건이다.
- 재현(클릭으로 직접 확인):
  1. `node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/qa-int-r1-edgeclick.mjs --url http://localhost:5180/ --width 1280 --height 800 --dpr 1`
     - (10,9)는 검정, (10,10)은 흰색으로 칠한 뒤 스크린샷에서 흰색이 시작되는 장치 줄 262를 찾는다. 이 줄은 (10,10)의 맨 윗줄이다.
     - clientY 262에 포인터를 두면 hover가 (10,9)이고, 클릭하면 (10,9)가 `#ff0000`이 되고 (10,10)은 `#f8f8f8` 그대로다.
     - 강제 배율 1.5에서도 같다(장치 줄 377, clientY 251.333, 칠해진 화소 (10,9)).
  2. `node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/qa-probes/browser/qa-int-r1-edgeclick-z1.mjs --url http://localhost:5180/ --width 1280 --height 800 --dpr 1`
     - 64×64 문서, 줌 1. 행 20이 보이는 장치 줄 346을 x 10·32·50에서 클릭했다. 세 번 모두 hover와 칠해진 화소가 행 19였다.
- 영향:
  - 줌 1에서는 모든 클릭이 커서가 가리키는 행보다 한 행 위를 칠한다. 큰 문서(512×512)는 기본 창에서 화면 맞춤 줌이 1이다(fitZoom: 512 × z × 10 ≤ 639 × 9).
  - 줌 2·4에서는 장치 줄의 절반·4분의 1에서 위 화소를 칠한다.
  - 참고 화풍 작업(32×32, 줌 16)에서는 화소마다 맨 윗줄 1줄에서만 생긴다. 커서 미리보기가 같은 화소를 표시하므로 작업자가 알아챌 수는 있다.
  - `pixel-art-domain` 1절 규칙 "반올림이나 비율 누락이 있으면 클릭한 칸 옆 칸이 칠해진다"에 해당한다.
- 고칠 방법:
  1. `renderer.metrics()`가 브라우저가 버퍼를 놓는 장치 화소 경계를 기준으로 값을 돌려준다: `left = deviceEdge(r.left, dpr) / dpr`, `top = deviceEdge(r.top, dpr) / dpr`, `cssWidth = canvas.width / dpr`, `cssHeight = canvas.height / dpr`. 그러면 viewport 식이 `clientX × dpr − round(left × dpr)`이 되어 화면과 같아진다.
  2. `viewportApi.clientToPixel`(viewport.ts:63-71)에서 장치 좌표를 1/64 장치 화소 격자에 맞춘 뒤(`Math.round(d × 64) / 64`) `Math.floor`한다. float32 포인터 좌표 오차를 없애기 위해서다.
  3. CanvasMetrics 주석(types.ts:11-13)의 "left·top·cssWidth·cssHeight는 getBoundingClientRect() 값"을 바꿔야 하므로 계약 변경이 필요하다. dpr을 CanvasMetrics에 따로 넣는 방법도 있다. 어느 쪽이든 `pixelToClient`, `panBy`, `zoomAt`, 디버그 훅(hook.ts:279)이 같은 metrics를 쓰므로 함께 맞춰진다.
  4. 회귀 확인: `qa-int-r1-sweep.mjs`와 `qa-int-r1-sweep-zoom.mjs`의 정수 위치 불일치가 모든 배율에서 0이어야 한다. Node 테스트로는 top 39, CSS 높이 639.21875, 버퍼 639, 원점 63, 줌 16에서 clientY `39 + 63 + 16k`가 행 k가 되는지 확인한다.

#### N6. minor — syncSize 계약 주석이 구현(가장자리마다 반올림)과 다르다

- 담당 항목: render-canvas. 계약 변경 필요(주석 문구만)
- 위치: src/render/types.ts:106
- 내용: 3절. 구현이 브라우저와 맞으므로 주석을 구현에 맞춘다. 제안 문구는 3절에 있다. N5를 고치며 CanvasMetrics 주석을 바꿀 때 함께 고치면 계약 개정이 한 번으로 끝난다.

```json
[
  {
    "id": "N5",
    "severity": "major",
    "item_id": "render-canvas",
    "boundary": "입력 → 화소 좌표(renderer.metrics ↔ viewport.clientToPixel ↔ 브라우저의 캔버스 배치)",
    "file": "src/render/viewport.ts",
    "line": 41,
    "related_files": ["src/render/renderer.ts:279-289", "src/render/types.ts:11-13", "src/render/viewport.ts:63-71", "src/debug/hook.ts:279", "src/ui/canvas-input.ts:182-187"],
    "problem": "계약 변경 필요. clientToDevice가 (client − rect.top) × canvas.height / rect.height로 장치 좌표를 구하지만 브라우저는 버퍼 행 r을 장치 줄 round(top × dpr) + r에 1:1로 그린다. 두 값이 ±0.5 장치 화소까지 달라, 차이가 음수인 축에서는 정수 좌표 포인터가 문서 화소의 첫 장치 화소 줄에 있을 때 위(왼쪽) 화소가 hover되고 칠해진다. dpr 1·1280×800(CSS 높이 639.21875, 버퍼 639)에서 줌 16이면 행 경계 32곳 모두, 줌 1이면 모든 클릭이 한 행 위를 칠한다. 배율 1.5·2의 행, 1.25·1.75의 열(float32 좌표 오차)에서도 생긴다. N1 수정 전에도 같은 결과(수정이 만든 결함 아님). 화소 중심 클릭은 정상",
    "repro": "headless-run.mjs _workspace/qa-probes/browser/qa-int-r1-edgeclick.mjs --url http://localhost:5180/ --width 1280 --height 800 --dpr 1 → (10,10)의 맨 윗줄(장치 줄 262)을 clientY 262로 클릭하면 (10,9)가 칠해짐. qa-int-r1-edgeclick-z1.mjs(줌 1)는 세 번 모두 한 행 위. 전체 측정은 qa-int-r1-sweep.mjs, qa-int-r1-sweep-zoom.mjs",
    "fix_hint": "renderer.metrics()가 left = deviceEdge(r.left, dpr)/dpr, top = deviceEdge(r.top, dpr)/dpr, cssWidth = canvas.width/dpr, cssHeight = canvas.height/dpr를 돌려주게 하고(또는 CanvasMetrics에 dpr을 넣고), viewport.clientToPixel에서 장치 좌표를 Math.round(d × 64)/64로 맞춘 뒤 floor한다. CanvasMetrics 주석(types.ts:11-13) 개정 필요. 회귀 기준: qa-int-r1-sweep·sweep-zoom의 정수 위치 불일치가 모든 배율에서 0"
  },
  {
    "id": "N6",
    "severity": "minor",
    "item_id": "render-canvas",
    "boundary": "Renderer.syncSize 계약 주석 ↔ renderer.ts 구현",
    "file": "src/render/types.ts",
    "line": 106,
    "related_files": ["src/render/renderer.ts:69-71", "src/render/renderer.ts:81-90", "src/render/renderer.ts:271-277"],
    "problem": "계약 변경 필요(주석 문구만). 주석은 'CSS 크기 × devicePixelRatio(반올림)'인데 구현은 가장자리마다 × dpr을 1/64 격자에 맞춰 반올림한 차이를 쓴다. 위치가 소수이면 1 장치 화소까지 다르다(top 11.475, 높이 501.15, 배율 1.25: 주석 626, 구현·브라우저 627). 구현이 브라우저와 맞다",
    "repro": "src/render/onion.test.ts의 '627·627·631행' 테스트 입력을 주석 식으로 계산하면 626",
    "fix_hint": "types.ts:106 주석을 '브라우저가 캔버스를 그리는 장치 화소 크기: getBoundingClientRect()의 각 가장자리 × devicePixelRatio를 1/64 장치 화소 격자에 맞춰 반올림하고 오른쪽 − 왼쪽, 아래 − 위를 크기로 쓴다'로 바꾼다. N5의 CanvasMetrics 주석 개정과 함께 한다"
  }
]
```
