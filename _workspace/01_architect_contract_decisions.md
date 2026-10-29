# 계약 변경 요청과 계약 지적 처리 기록

- 작성: editor-architect, 2026-10-14
- 계획 개정: 3(1\~3절), 4(4절), 6(5절, 2026-10-28) (`_workspace/01_architect_plan.json`)
- 입력: `_workspace/02_workflow_result_r2.json`의 `contractRequests` 4건, `_workspace/02_contract_notes_r2.md`의 계약 지적 7건, 통과 항목의 그 밖의 minor 지적(`_workspace/02_build_status.json`의 `items[].minor`)

## 1. 계약 변경 요청 4건

네 건을 모두 받아들였다. 거절한 요청은 없다.

| # | 요청한 항목 | 요청 | 판정 | 반영한 곳 |
| --- | --- | --- | --- | --- |
| R1 | core-raster | `RasterApi.createPixelPerfect()`를 `createPixelPerfect(mirrorAxis2: number \| null)`로 바꾸고, L자 모서리 b를 뺄 때 남은 점(새 점 c 포함)에 b나 대칭 점이 있으면 `remove`를 null로 둔다(변경안 A) | 받아들임 | `src/core/types.ts`의 `PixelPerfectFilter`·`RasterApi.createPixelPerfect` 주석과 시그니처. `core-raster` 항목 spec·수용 기준(R3-W1) |
| R2 | core-raster | `tools-paint` spec에 `createPixelPerfect(mirrorAxis2)`를 PlotOptions와 같은 값으로 만든다고 적고, 대칭 사례 수용 기준을 더한다 | 받아들임 | `tools-paint` 항목 spec·수용 기준(R3-W2) |
| R3 | app-file-actions | `EditorStore.markDirty(): void` 추가 | 받아들임 | `src/core/types.ts`의 `EditorStore.markDirty`. 수정 항목 `fix-store-mark-dirty`(R3-W1), `app-file-actions` spec(R3-W2) |
| R4 | app-file-actions | `app-main` 12단계: 기록을 먼저 읽고, 기록이 있으면 배너의 [복원]·[버리기]가 끝난 뒤 자동 저장을 시작한다 | 받아들임(문구 보완) | `src/app/types.ts`의 `AutosaveApi.start`·`FileActionDeps.hideBanner` 주석, `app-main` spec·수용 기준(W5) |

### R1·R2: 변경안 A를 고른 이유

- 결함: 필터가 대칭 축을 모르므로 b를 빼라고 알리면, 펜이 대칭이 들어간 PlotOptions로 restore할 때 b와 대칭 점이 함께 스냅샷으로 돌아간다. 대칭 점이 획에 남아 있으면 그 화소가 지워진다. 재현: 8×4, 축 7에서 (3,0)→(4,0)→(4,1) 획이 (3,1),(4,1)만 남긴다(`_workspace/qa-probes/core-raster.probe.test.ts`).
- 변경안 A는 시제품(`_workspace/tmp/core-raster-fixA/fixA.proto.test.ts`)이 무작위 획 12000개(축 null·홀수·짝수, clip 있음·없음 6가지 조합)에서 불일치 0건으로 확인했다.
- 버린 대안 B(계약 유지, 펜이 restore한 뒤 대칭 점을 다시 plot): 펜과 지우개가 같은 보정 코드를 따로 가져야 하고, "획 결과 = points()를 한 번에 칠한 결과" 조건이 raster.ts와 pen.ts 두 곳에 나뉜다. A는 이 조건을 raster.ts 한 곳에서 테스트로 고정한다.
- 주의: 매개변수가 없는 지금 구현도 바뀐 함수 타입에 대입되므로 타입 검사가 미구현을 잡지 못한다. 그래서 `core-raster` 수용 기준에 대칭 사례 두 개와 무작위 획 비교를 넣었다. 지금 타입 검사 오류는 `raster.test.ts`의 인자 없는 호출 6곳뿐이다.

### R3: `markDirty`를 고른 이유

- 결함: `replaceDocument`가 dirty를 false로 두고 dirty를 true로 만드는 수단이 히스토리 알림뿐이라, 복원 직후 메뉴 막대에 `*`가 없고 새 문서·열기가 확인 없이 진행된다(검증 확인용 P1).
- 버린 대안 1, `replaceDocument(doc, opts?: { dirty?: boolean })`: 복원은 `document.replace` 액션을 거치므로 `CoreAction`에 필드를 더하고 통과한 `actions.ts`까지 고쳐야 한다. 수정 항목이 두 개가 된다. `markDirty`는 `store.ts` 한 곳만 고친다.
- 버린 대안 2, 아무것도 바꾸지 않는 명령을 히스토리에 넣기: 눌러도 화면이 그대로인 실행 취소 단계가 생긴다(구현 담당 검토).
- 계약에 넣은 동작: dirty가 이미 true면 아무것도 하지 않는다. false면 dirty=true로 바꾸고 `{ keys: {'dirty'}, doc: null, live: false }`로 한 번 알린다. revision·히스토리는 그대로다. 자동 저장은 revision이 오른 알림에만 쓰므로 이 알림으로는 쓰지 않는다.
- 이 변경으로 `src/core/store.ts`(217)에 TS2741 오류가 생긴다. 고치는 수정 항목 `fix-store-mark-dirty`를 다음 실행의 첫 웨이브(R3-W1)에 두었다.

### R4: 자동 저장 시작 시점

- 결함: 배너는 모달이 아니므로 배너를 둔 채 편집하면 1초 뒤 옛 기록이 지금 문서로 덮인다. 그 뒤 [복원]을 누르면 옛 작업이 아니라 방금 편집한 문서가 돌아온다(검증 확인용 P11).
- 받아들인 방식: 시작할 때 `autosaveApi.read`를 먼저 부른다. 기록이 없으면 바로 `start`, 있으면 `hideBanner`(복원·버리기 뒤)에서 `start`한다.
- 남는 문제와 보완: 배너를 둔 채 오래 편집하고 탭을 닫으면 새 작업은 자동 저장되지 않는다. 사용자가 이 상태를 알 수 있게 배너 문구에 "복원하거나 버리기 전에는 자동 저장하지 않습니다"를 넣도록 `app-main` spec과 수용 기준에 적었다. 옛 기록과 새 작업을 둘 다 지키려면 기록 키를 둘로 나눠야 하는데, MVP 범위(자동 저장 기록 하나)를 넘는다.

## 2. 계약 지적 7건(`02_contract_notes_r2.md`)

| # | 지적 | MVP 사용 영향 | 처리 |
| --- | --- | --- | --- |
| N1 | core-fill-outline `outline.ts:121`: clip 밖 위치를 세지 않아 선택 영역이 있으면 잘림 수가 항상 0 | 있음. 전체 선택(Ctrl+A) 상태에서 외곽선이 캔버스 밖으로 잘려도 경고가 없다 | 계약 `OutlineResult.clipped`·`OutlineOptions.clip` 주석을 고쳤다. 캔버스 밖 위치는 clip과 관계없이 판정용 불투명 화소의 이웃이면 센다. 수정 항목 `fix-outline-clipped`(R3-W1) |
| N2 | core-foundation `history.ts:214`: 기록이 비었을 때 undo가 트랜잭션만 취소하고 알리지 않는다 | 없음. `actionsApi`가 `edit.undo`·`edit.redo` 앞에서 획을 취소하고 `notifyLivePixels`를 부른다(`actions.ts:191-196` cancelStroke, `:235-236` ENDS_STROKE, `:900`). 실행 취소는 단축키·메뉴·디버그 훅 모두 액션을 거친다 | 계약 `History.undo`·`redo` 주석에 "cancel은 알리지 않으니 호출 쪽이 알린다"를 적었다. 수정 항목 없음 |
| N3 | core-commands-store `types.ts:406`: `StoreChange.keys` 주석과 구현(문서 변경 알림에 dirty를 늘 넣음)이 다르다 | 없음(패널이 한 번 더 그릴 뿐) | 계약 주석만 구현에 맞췄다. `fix-store-mark-dirty` 수용 기준에서 이 규칙을 테스트로 고정한다 |
| N4 | io-export `export.ts:127`: 프레임 filename `'{이름} {i}.png'`이 Phaser `createFromAseprite`의 프레임 키(`'0'`, `'1'`…)와 맞지 않는다 | 파일 이름 규칙 자체는 없음(MVP의 frameTags가 항상 빈 배열이라 `createFromAseprite`가 애니메이션을 만들지 않는다). 다만 시트 대화상자의 Phaser 안내가 `createFromAseprite`를 권하므로, 안내대로 하면 애니메이션이 하나도 생기지 않는다 | 프레임 filename 규칙(Aseprite 기본 형식)은 유지하고, 결정은 태그 기능(F-tags, 다음 단계) 때로 미룬다. 숫자만 쓰는 이름은 시트 여러 장을 함께 불러올 때 프레임 이름이 겹칠 수 있다. 안내 문구는 수정 항목 `fix-dialogs-enter-phaser`(R3-W2)가 `generateFrameNames`를 쓰는 문장으로 바꾸고, 이 문서의 프레임 이름 범위를 보이게 한다 |
| N5 | io-export `export.ts:45`: 문서 이름의 경로·예약 문자를 거르지 않는다 | 있음. 이름 `hero/run:1`이면 브라우저가 내려받을 때 이름을 바꿔 `meta.image`와 실제 PNG 이름이 달라지고, 엔진 로더가 이미지를 못 찾는다 | 계약 `FILE_NAME_UNSAFE_CHARS`와 `FileNameApi.stem`(새 파일 `src/io/filename.ts`)을 두고, `ExportApi`·`ProjectApi.filename` 주석을 줄기 기준으로 고쳤다. 수정 항목 `fix-io-filenames`(R3-W1), 팔레트 파일 이름은 `app-file-actions`(R3-W2) |
| N6 | core-actions `actions.ts:729`: N1이 소비자 쪽에서 나타난 것 | N1과 같음 | N1 수정으로 해결한다. `actions.ts`는 이미 selection을 clip으로 넘기고 clipped > 0이면 warn을 내므로 고치지 않는다 |
| N7 | ui-preview-effects `preview-panel.ts:344`: 미리보기 CSS 크기가 캔버스 크기와 같아 devicePixelRatio 1.25·1.5에서 소수 배율로 다시 확대된다 | 있음. 화소 폭이 고르지 않다(픽셀 정확성 규칙 "정수 배율") | 계약 `PreviewSettings.scale` 주석에 CSS 크기 규칙(캔버스 크기 × max(1, round(dpr)) ÷ dpr)을 적었다. 캔버스 크기(문서 × 배율)는 그대로라 통과 항목의 수용 기준(64×64)과 맞는다. 수정 항목 `fix-preview-dpr`(R3-W2) |

## 3. 그 밖의 통과 항목 지적

### 이번 개정에서 처리한 것

| 지적 | 처리 |
| --- | --- |
| core-foundation `history.ts:162`: `tx.snapshot()`이 내부 객체를 그대로 돌려준다 | 계약 `Transaction.snapshot` 주석에 "읽기 전용"을 적고, `tools-paint`·`tools-shape-select` spec에도 적었다 |
| core-document `document.ts:171`: validate가 계약 주석에 없는 규칙 5가지를 검사한다 | 계약 `DocumentApi.validate` 주석에 규칙 전체를 적었다(구현은 그대로) |
| io-png `png.ts:71`: 비트 깊이 8 미만 Adam7 PNG를 Error로 거절한다 | 계약 `PngApi.decode` 주석에 예외로 적었다(구현은 그대로) |
| render-viewport `viewport.ts:143`: panBy를 나눠 부르면 반올림 오차가 쌓인다 | 계약 `ViewportApi.panBy` 주석에 "끌기는 시작 시점 view에 누적 이동량을 넘긴다"를 적었다. ui-input은 이미 이렇게 구현했다 |
| io-project-palette `project.ts:181`: 첫 청크가 IHDR인지 보지 않아 엉뚱한 오류 문구가 나온다 | `fix-io-filenames`에 포함했다(같은 파일을 고친다) |
| ui-dialogs `dialog.ts:60`: 내보내기 대화상자를 열자마자 Enter를 누르면 아무 일도 없다 | 계약 `DialogApi` 주석에 Enter 예외 목록(BUTTON·SUMMARY·TEXTAREA·A)을 적었다. 수정 항목 `fix-dialogs-enter-phaser` |
| ui-layers-timeline `layers-panel.ts:363`, `:286`: 슬라이더·select·체크박스를 마우스로 조작한 뒤 초점이 남아 단축키가 막히고, →가 불투명도를 바꾸며 실행 취소 기록을 쌓는다 | 수정 항목 `fix-panel-focus`(R3-W2) |
| ui-preview-effects `effects-panel.ts:232`: 같은 색을 대문자로 넣으면 입력칸에 대문자가 남는다 | `fix-preview-dpr`에 포함했다(같은 항목의 파일, 같은 테스트 파일) |
| core-raster `raster.test.ts:95`: Bresenham `e2 == dy` 경우의 기대값이 없다 | `core-raster` 수용 기준에 `line((0,0),(3,4))` 기대값을 더했다 |
| app-file-actions `autosave.ts:37`: 획 도중 자동 저장 | 구현 담당이 이미 고쳤다(`autosave.ts:39`). 계약 `AutosaveApi.start` 주석과 `app-file-actions` 수용 기준에 고정했다 |
| core-commands-store `store.ts:139`: 없는 레이어 id로 set하면 기존 값을 유지한다 | 처리할 것 없음. `core-actions`가 `layer.select` 전에 레이어가 있는지 확인한다(`actions.ts:404`, `:433`) |

### 미룬 것과 이유

| 지적 | 미룬 이유 |
| --- | --- |
| core-foundation `color.test.ts:22`, `buffer.test.ts:118` 테스트 보강 | 구현은 맞다(QA 확인용 테스트로 확인). 동작에 영향이 없다 |
| core-commands-store `commands.test.ts:173` redo 객체 동일성 테스트 | 구현은 맞다(QA 확인). 동작에 영향이 없다 |
| ui-color-palette `palette-panel.test.ts:250` 테스트 이름과 검사 범위 | 동작에 영향이 없다. 견본 수 일치는 통합 검증에서 브라우저로 확인한다 |
| core-fill-outline `fill.ts:45` 계약 밖 색 값(r=300)에서 채우기가 끝나지 않음 | `actionsApi`가 모든 색 입력을 0\~255 정수로 검사한다(`actions.ts:80`, `:328`, `:532`, `:567`, `:575`). 그래서 도구에 계약 밖 색이 들어가지 않는다. fill.ts를 지금 고치면 같은 웨이브에서 fill.ts를 읽는 `tools-paint`가 그 수정 항목에 묶인다 |
| core-document `composite.ts:25` 반올림 경계에서 1 작게 나옴, `:35` 알파 0인데 RGB가 남음 | 반투명 합성에서만 생기고 차이는 채널값 1이다. 화면·스포이트·내보내기가 모두 같은 함수를 써서 앱 안에서는 값이 같다. 알파 1\~2 화소는 도구가 만들지 않는다. 고치려면 composite.ts를 읽는 `tools-paint`(스포이트)·`debug-hook`과 다른 웨이브에 수정 항목을 하나 더 두어야 한다. 반투명 내보내기를 다시 검증할 때 함께 고친다 |
| io-png `png.ts:86` 마지막 행 자료가 모자란 PNG를 0으로 채움 | MVP의 decode 입력은 encode가 만든 셀 PNG뿐이다. 외부 PNG를 읽는 기능(참고 이미지 레이어, 다음 단계)을 넣을 때 고친다 |
| render-viewport `viewport.ts:88` 비율 1.25에서 줌 1로 축소할 때 앵커가 옆 화소를 가리킴 | 새 줌이 1일 때만 생기고 문서 위치 어긋남은 0.5 장치 화소 이하로 계약 허용 범위다 |
| render-canvas `renderer.ts:176` 획 도중 프레임을 옮긴 뒤 취소하면 어니언 틴트가 남음 | UI에서 재현 경로가 없다. 획 도중에는 단축키가 `isBusy`로 막히고, 포인터 캡처 때문에 타임라인을 누를 수 없다 |
| core-actions `actions.ts:208` notice seq가 clear 뒤에도 이어짐 | 구현은 계약 `Notice` 주석과 맞고, 통과 항목 spec 문구만 다르다. 통과 항목 정의는 고치지 않는다(editor-design 8절) |
| core-actions `actions.ts:900` 실패하는 액션도 진행 중인 획을 취소함 | 포인터를 누른 채 그런 액션을 보내는 UI 경로가 없다(단축키는 `isBusy`로 막힌다) |
| core-actions `actions.ts:414` 구독자 예외 때 활성 레이어·프레임 갱신이 빠짐 | 패널 update가 예외를 던질 때만 생긴다. 통합 검증에서 콘솔 오류가 나오면 다시 본다 |
| ui-shell `shell.ts:178` documentTitle을 쓰지 않음 | 동작에 영향이 없다 |
| ui-color-palette `palette-panel.ts:297` 오른쪽 클릭 뒤 견본에 초점이 남음 | ui-input이 Space keydown을 캡처 단계에서 막아 조립된 앱에서는 문제가 생기지 않는 것을 QA가 확인했다 |
| ui-layers-timeline `layers-panel.ts:186` listbox 안 체크박스, 키보드로 레이어 선택 불가 | 키보드 레이어 선택은 MVP 명세에 없다 |
| ui-input `canvas-input.ts:44` 휠 줌이 두 칸에 한 단계만 움직이는 경우 | 구현 담당이 의도해 넣은 동작이다. UX 검토에서 실제 마우스로 확인한 뒤 정한다 |

## 4. 개정 4: 통합 재검증의 계약 변경 요청 2건

- 입력: `_workspace/03_qa_integration.md` 맨 아래 "재검증(수정 1회차 뒤)" 절의 N5(major), N6(minor). 오케스트레이터가 넘긴 범위는 이 두 건뿐이다. N2\~N4와 항목 검증 때 남긴 minor 지적은 다루지 않았다.
- 두 건을 모두 받아들였다. 거절한 요청은 없다.

| # | 요청 | 판정 | 반영한 곳 |
| --- | --- | --- | --- |
| N5 | `renderer.metrics()`가 브라우저의 캔버스 배치 기준(가장자리마다 장치 화소 반올림)으로 값을 돌려주게 하고, `viewport.clientToPixel`이 장치 좌표를 1/64 격자에 맞춘 뒤 floor한다. `CanvasMetrics` 주석 개정 | 받아들임(QA 제안 중 `cssWidth` 식만 바꿈) | `src/render/types.ts`: `LAYOUT_UNITS_PER_DEVICE_PX` 추가, `CanvasMetrics`·`ViewportApi.clientToPixel`·`pixelToClient`·`zoomAt`·`Renderer.metrics` 주석. 수정 항목 `fix-canvas-pointer-mapping`(R4-W1) |
| N6 | `Renderer.syncSize` 주석을 구현(가장자리마다 1/64 격자에 맞춰 반올림한 차이)에 맞춘다 | 받아들임 | `src/render/types.ts`의 `Renderer.syncSize` 주석. 구현은 이미 맞아 수정 항목이 없다 |

### N5: 고른 방식

- 원인 확인: dpr 1, 창 1280×800에서 캔버스는 top 39, CSS 높이 639.21875, 버퍼 639다. viewport는 `(clientY − 39) × 639 / 639.21875`로 장치 좌표를 구한다. 그래서 행 10의 첫 장치 줄 262를 누르면 222.92가 되어 행 9가 고른다. 오차는 위치 차이가 아니라 비율 차이에서 왔다. 격자 맞춤만으로는 고칠 수 없다(차이 0.08 장치 화소).
- `CanvasMetrics`의 여섯 필드는 그대로 두고 뜻만 바꿨다. `left·top`은 브라우저가 캔버스를 그리기 시작하는 장치 화소 경계 ÷ dpr, `cssWidth·cssHeight`는 그리는 상자의 장치 화소 크기 ÷ dpr이다. 장치 화소 경계 E는 `syncSize`가 버퍼 크기를 정할 때 쓰는 식과 같다. 그래서 syncSize 뒤에는 viewport의 장치 좌표가 `clientY × dpr − E(rect.top)`이 된다.
- QA 제안 `cssWidth = canvas.width / dpr` 대신 `(E(rect.right) − E(rect.left)) / dpr`을 썼다. syncSize 뒤에는 두 값이 같다. 창 크기가 바뀐 직후처럼 버퍼를 아직 맞추지 않았으면 브라우저가 버퍼를 늘이거나 줄여 그린다. 이때 그리는 상자 크기로 비율을 구해야 포인터가 그 확대를 따라간다. 이전 계약 주석이 "CSS 확대·축소까지 반영"하려던 목적도 이 식이 이어 간다.
- 포인터 장치 좌표의 1/64 격자 맞춤은 계약 상수 `LAYOUT_UNITS_PER_DEVICE_PX`로 두었다. 배율 1.25에서 장치 열 508의 clientX 406.4는 float32로 406.39999가 되어 357.99999 → 앞 열이 된다. 수정 1회차가 가장자리 반올림에 쓴 값(renderer.ts의 지역 상수 64)과 같은 값을 계약에서 함께 쓰게 했다.
- 버린 대안
  - `CanvasMetrics`에 `dpr`·`deviceLeft`·`deviceTop` 필드 추가: 뜻은 더 분명하지만, 객체 리터럴로 `CanvasMetrics`를 만드는 통과 항목 테스트 5개(`viewport.test.ts`, `onion.test.ts`, `input.test.ts`, `hook.test.ts`, `app.test.ts`)와 QA 확인용 테스트 3개에 타입 오류가 난다. 수정 항목이 render 1개에서 4개로 늘고 모두 첫 웨이브에 두어야 한다. 지금 테스트의 metrics 값(left 10, top 20, css 400×300, 장치 800×600)은 바뀐 뜻에서도 올바른 값(dpr 2, 정수 경계)이라 고칠 필요가 없다.
  - viewport만 고치기(격자 맞춤 또는 허용 오차): 위 원인 확인대로 dpr 1의 행 오차를 없애지 못한다.
  - `canvasMetricsFor`를 계약 `RendererApi`에 넣기: 통과한 `renderer.ts`의 `rendererApi` 객체가 타입 오류가 난다. renderer.ts와 그 테스트만 쓰는 함수라 모듈 경계를 넘지 않는다.
- 설계 때 확인한 것(`_workspace/tmp/r4/`)
  - 새 브라우저 시나리오 `_workspace/qa-probes/browser/r4-pointer-sweep.mjs`를 현재 코드(5180)에서 실행했다. 줌 16/줌 1의 행·열 불일치는 dpr 1 행 32/64, 강제 배율 1 행 32/64, 1.25 열 5/13, 1.5 행 32/64, 1.75 열 23/37, 2 행 32/64건이다(`base-*.json`). 스크린샷에서 잰 버퍼 0행·0열의 장치 화소 위치(39·120, 49·150, 58·180, 68·210, 78·240)는 E 식의 결과와 같다.
  - `src`를 복사한 사본(`proto/`)에 수정안을 적용해 별도 서버(5181, 의존성 캐시 분리)로 같은 시나리오를 실행했다. 6가지 모두 불일치 0건, 클릭 실패 0건, 콘솔 오류 0건이다(`proto-*.json`).
  - 같은 사본에서 기존 테스트 982개가 모두 통과하고 타입 검사 오류가 0건이다. 테스트 초안 31개(`proto/src/render/pointer-mapping.test.ts`)가 통과하고, 변이 4개(metrics를 rect 그대로, 격자 맞춤 제거, `cssWidth = 버퍼/dpr`, 가장자리 내림)를 모두 잡는다(각각 26·8·1·10개 실패). 초안을 더한 사본 전체는 테스트 1013개가 통과한다.
- 설계 중 생긴 일: 사본을 만들며 프로젝트 안에 `index.html`과 `tsconfig.json` 사본을 만들었더니 5180 서버가 열린 페이지를 다시 불러와 기준 측정 두 번이 끊겼다(다시 측정했다). 처음 띄운 5181 서버는 의존성 캐시(`node_modules/.vite`)를 5180과 함께 써서 다시 만들었다. 바로 종료하고 캐시를 사본 안에 두는 설정으로 다시 띄웠다. 5180 서버는 계속 응답했고, 그 뒤 측정은 모두 정상이었다. 수정 항목 spec에 프로젝트 안에 `.html`·`tsconfig.json`을 새로 만들지 말라고 적었다.

### N6

- 주석을 `width = E(rect.right) − E(rect.left)`, `height = E(rect.bottom) − E(rect.top)`로 고치고, 한 번에 반올림하면 생기는 차이(top 11.475, 높이 501.15, 배율 1.25: 626 대 627)를 적었다. 정수로 반올림된 `clientWidth·clientHeight`를 쓰지 않는다는 점도 적었다.
- 구현(`renderer.ts`의 `deviceCanvasSize`·`syncCanvasSize`)은 브라우저 측정과 맞으므로 고치지 않는다. `fix-canvas-pointer-mapping`은 지역 상수 64를 계약 상수로 바꾸기만 한다.

## 5. 개정 6: 개정 5 통합 검증의 결함과 남은 계약 메모

- 입력: `_workspace/03_qa_integration.md`의 N7·N8(major), B42·N9·N2\~N4(minor), `_workspace/03_reviewer_mcp_report.md` 문제 목록 1\~4, 구현 중 기록된 계약 메모 28건(`_workspace/tmp/contract-notes-pending.txt`, 이전 개정 것 포함)
- 범위: MCP 관련은 이번에 처리한다. MCP와 관계없는 이전 지적은 N8과 같은 파일(file-actions.ts, autosave.ts, main.ts)을 고치며 함께 풀리는 것만 처리하고 나머지는 미룬다(오케스트레이터 지시).
- 계획: 새 웨이브 R6-W1\~R6-W3에 수정 항목 12개. 통과 항목 정의는 고치지 않았다. 결정 근거는 아키텍처 문서 11절 D58\~D71, 동작 규칙은 8-2절과 13-6절이다.

### 5-1. major 2건

| # | 결함 | 판정 | 계약 변경 | 수정 항목 |
| --- | --- | --- | --- | --- |
| N7 | 실시간 탭에서 사람이 펜을 누른 채 긋는 동안 MCP `draw_pixel_map`이 오면 사람 획이 사라진다(히스토리가 활성 트랜잭션을 취소) | 받아들임. 검증 담당 제안(브리지 클라이언트가 `isBusy` 동안 미룸)에 훅 쪽 거부를 더했다 | `src/debug/types.ts`: `BridgeClientDeps.isBusy`·`now`, `BRIDGE_WAIT_WHILE_BUSY`(메서드별 대기 여부), `BRIDGE_BUSY_POLL_MS`(50), `BRIDGE_BUSY_WAIT_MS`(8000), `BRIDGE_BUSY_MESSAGE`, `BridgeClientApi.start` 실행 순서 규칙 1)\~5), `HOOK_STROKE_ACTIVE_MESSAGE`(`stroke`·`drawPixelMap` 거부) | fix-live-busy-transfer, fix-hook-v3(R6-W1), fix-app-main-automation(R6-W2) |
| N8 | 실시간 `autosave_resolve`가 기록 없을 때 오류 대화상자를 띄우고 10초 뒤 "탭이 멈췄다" 오류, 대화상자가 단축키를 막음 | 받아들임. 두 제안을 모두 썼다(자동화 경로는 대화상자 없이 실패, 요약에 배너 상태) | `src/app/types.ts`: `FileActionDeps.interactive`, `FILE_ACTION_NEEDS_DIALOG_MESSAGE`. `src/debug/types.ts`: `DebugDeps.dispatch`(자동화 디스패처), `DebugDeps.autosave`, `DebugSummary.autosave`, `DebugAutosave`, `DEBUG_AUTOSAVE_NONE` | fix-file-actions-quiet(R6-W1), fix-app-main-automation, fix-tools-doc(R6-W2) |

N7에서 훅을 직접 부르는 다른 경로도 정했다(오케스트레이터 요청). 트랜잭션을 스스로 여는 훅 함수는 `stroke`와 `drawPixelMap` 둘이고, 둘 다 활성 트랜잭션이 있으면 거부한다. `run`·`loadPalette`·`loadProject`는 액션 처리기가 획을 취소하고 화면에 알리는 기존 경로라 셀과 화면이 어긋나지 않는다. 실시간 MCP 경로에서는 브리지가 이 함수들도 기다리므로 사람 획이 취소되지 않는다. 저장·내보내기도 기다린다(그리다 만 획이 파일에 들어가지 않게).

N8의 원칙("MCP·훅 경로는 사람의 응답을 기다리는 창을 열지 않는다")은 처리기 단위로 지켰다. 훅에 넘기는 디스패처의 파일 처리기가 `interactive: false`라, 대화상자를 여는 모든 경로(`failWithDialog` 세 곳, `confirmDiscard`, `pickText`)가 자동화 경로에서 닫힌다. 화면 배너 버튼은 지금처럼 대화상자를 쓴다(브라우저 회귀 확인 `interactiveKept` 묶음).

설계 때 지금 코드로 재현 자료를 실행한 결과(`_workspace/tmp/mcp/r6-dry/`): midstroke는 humanSafe 8개 확인 실패(사람 획 9화소가 MCP 요청 뒤 사라짐, 10초 누르는 동안 MCP 화소가 칠해짐), autosave는 A02·C02가 10,002ms·10,004ms 뒤 서버 시간 초과 문구로 끝나고 탭에 대화상자가 떴다(hookA `settled: false`, `dialogs: 1`), transfer는 T04가 사람이 그린 탭 문서를 덮어썼다(`tabKeptAfterRefusal: false`).

### 5-2. minor

| 지적 | 판정 | 처리 |
| --- | --- | --- |
| B42 대상이 바뀐 첫 호출이 처리 함수 검사로 실패하면 `targetSwitched`가 사라짐 | 받아들임 | 계약 `McpToolKit.fail(message, acquired?)`, `afterAcquire(acquired, run)`. fix-mcp-tool-kit(R6-W1), 다섯 도구 묶음 수정 항목(R6-W2). 판정은 `_workspace/qa-probes/qa-int-r5-switched.probe.test.ts` 7개 테스트 |
| N9 `editor_target {transfer: true}`가 탭의 저장 안 한 작업을 덮어씀 | 받아들임 | 계약 `TargetSwitchOptions.discard`, `TARGET_TRANSFER_DIRTY_MESSAGE`, `TargetRouter.setMode` 주석, `LoadProjectOptions.markDirty`. 거부하면 모드도 바꾸지 않는다. fix-live-busy-transfer, fix-tools-doc |
| MCP 검토 1번: 앞 호출의 알림이 다른 도구 결과에 계속 붙음 | 받아들임 | 계약 `DebugSummary.noticeSeq`, `McpToolKit.changeInfo` 주석(순번이 바뀐 경우에만 notice). fix-hook-v3, fix-mcp-tool-kit |
| MCP 검토 2번: 실행 취소가 선택 영역·활성 레이어·프레임을 되돌리지 않음 | 동작은 바꾸지 않음(코어 히스토리 동작, 명세 9절의 알려진 제약). 결과 보강만 받아들임 | `edit_undo`·`edit_redo` 결과에 `activeLayerIndex`·`activeFrame`·`selection`. 안내문에 한 문장. fix-tools-doc |
| MCP 검토 3번: `palette_edit set`이 중복 색을 받음 | 받아들임 | 같은 색은 두 칸에 두지 않는다. `set`·`doc_new palette`는 첫 위치만 남기고 `skippedDuplicates`, `update`로 다른 칸의 색을 넣으면 `changed: false`. 액션(`palette.set`)은 고치지 않고 도구에서 거른다(D66). fix-tools-struct, fix-tools-doc |
| MCP 검토 4번: 안내문·설명 보강 세 가지 | 받아들임 | `MCP_SERVER_INSTRUCTIONS`(계약, 1,569자)에 기본 팔레트 8색, 색 교체 전 원본 내보내기, `view_image {frame: 'all', maxSize: 1024, grid: false}`를 넣고 권장 순서에서 `palette_edit`를 뺐다. 도구 설명은 `effect_replace_color`(fix-tools-draw), `view_image`(fix-tools-read). 정의 크기 상한은 그대로 두고 기존 설명을 줄인다(D68) |
| N4 훅 `savePalette`가 `.gpl` `Name:` 줄에 문서 이름을 그대로 넘김 | 받아들임 | fix-hook-v3(hook.ts를 고치는 김에). `palette_save`가 이 경로를 쓴다 |
| N2 태그가 있는 문서에서 프레임을 지우거나 옮기면 다시 열 수 없음 | 미룸 | MCP와 관계없다. MVP에서 태그를 만드는 기능(UI·도구)이 없어 태그는 외부에서 만든 프로젝트 파일에만 있다. 태그 기능(F-tags, 다음 단계)을 넣을 때 프레임 명령과 함께 고친다 |
| N3 효과 패널 select를 마우스로 바꾼 뒤 단축키가 동작하지 않음 | 미룸 | MCP와 관계없는 화면 불편이다. 고치려면 통과 항목 ui-preview-effects의 effects-panel.ts와 테스트를 고쳐야 해 개정 범위가 UI로 넓어진다. 개정 3의 fix-panel-focus와 같은 방식(마우스 조작 뒤 초점 해제)으로 다음 UI 개정에서 고친다 |

### 5-3. 계약 메모 28건

받아들인 것(이번 개정에서 계약·주석·항목으로 맞춤):

| 메모 | 처리 |
| --- | --- |
| [mcp-files] `files.ts:75` 빈 경로 오류 문구에 root가 없음 | 계약 `McpFiles.resolve` 주석을 구현에 맞춰 "빈 경로는 받은 경로 없이 '경로가 비어 있다' 문구"로 고쳤다. 동작은 맞고(빈 경로에는 보여 줄 경로가 없다) 수용 기준에도 영향이 없어 수정 항목은 없다 |
| [mcp-bridge-server] `bridge-server.ts:299` 메서드별 반환 타입을 실행 중 검사 없이 넘김 | 계약 `EditorTarget` 주석에 "JSON 경계를 믿는다. 훅 반환 타입을 바꾸면 JSON 왕복 여부를 함께 확인한다"를 적고, 경계 표 B40에 확인할 것으로 넣었다 |
| [debug-bridge-client]·[app-main-mcp-bridge] 연결 표시 위치(계약·명세는 `#pxe-statusbar` 끝, 구현은 `.pxe-status` 패널) | 구현 쪽이 배치상 맞다(QA 측정: 높이 변화 0, 한 줄 오른쪽 끝). 계약 `BRIDGE_UI` 주석을 "상태 표시줄 패널 요소(`.pxe-status`, flex)의 마지막 자식, `margin-left: auto`"로 고치고 B47을 맞췄다. 패널이 자식을 다시 만들면 표시가 사라지는 의존은 B47 확인 항목으로 남겼다 |
| [mcp-tool-kit] `types.ts:547` 오류 문구 조사를 고정해 적음 | 계약 `layerError`·`frameError`·`pointError` 주석에 "이/가는 숫자 끝 발음으로 고른다"를 적었다. 후속 테스트는 부분 문자열로 단언한다 |
| [mcp-router] `types.ts:423` 실시간 탭이 바뀌어도 switched가 null | 계약 `TargetAcquired.switched` 주석에 탭 번호 비교를 넣었다. fix-live-busy-transfer |
| [tools-doc] `types.ts:531` `fail`에 acquired 인자가 없음 | B42와 같다. 받아들임 |
| [app-main] `main.ts:155` 배너 중 작업이 [버리기] 뒤 기록되지 않음 | N8과 같은 파일이라 함께 처리한다. 계약 `AutosaveHandle.saveNow`, main.ts의 hideBanner가 dirty일 때 부른다(D62). fix-file-actions-quiet, fix-app-main-automation |
| [debug-hook] `hook.ts:77` 디스패처가 Promise를 돌려주면 syncResult가 ok false | 지금 디스패처는 CoreAction 결과를 동기로 돌려주고(`dispatcher.ts:27`), 새 자동화 디스패처도 같은 `dispatcherApi.create`다. 계약 `DispatcherApi.create`와 `PxeDebugApi.run` 주석에 "CoreAction 결과는 동기"를 적어 고정했다. 수정 항목은 없다 |

개정 3·4에서 이미 처리한 것(목록에 이전 개정 것이 함께 들어 있었다):

| 메모 | 처리한 곳 |
| --- | --- |
| [core-fill-outline] `outline.ts:121`, [core-actions] `actions.ts:729` 선택 영역이 있으면 잘림 수 0 | 개정 3 fix-outline-clipped(통과) |
| [core-foundation] `history.ts:214` 빈 기록 undo가 알리지 않음 | 개정 3 계약 `History.undo` 주석(2절 N2) |
| [core-document] `document.ts:171` validate 규칙 | 개정 3 계약 `DocumentApi.validate` 주석 |
| [io-png] `png.ts:71` 8비트 미만 Adam7 거절 | 개정 3 계약 `PngApi.decode` 주석 |
| [render-viewport] `viewport.ts:143` panBy 반올림 누적 | 개정 3 계약 `ViewportApi.panBy` 주석 |
| [core-commands-store] `types.ts:406` StoreChange.keys | 개정 3 계약 주석(2절 N3) |
| [io-export] `export.ts:127` Phaser 프레임 키 | 개정 3 fix-dialogs-enter-phaser(안내 문구), 이름 규칙은 태그 기능 때 결정(2절 N4) |
| [io-export] `export.ts:45` 파일 이름 문자 | 개정 3 fix-io-filenames(통과) |
| [ui-layers-timeline] `layers-panel.ts:363`, `:286` 초점 | 개정 3 fix-panel-focus(통과) |
| [ui-preview-effects] `preview-panel.ts:344` 소수 dpr | 개정 3 fix-preview-dpr(통과) |

미룬 것과 이유:

| 메모 | 미룬 이유 |
| --- | --- |
| [core-fill-outline] `fill.ts:45` 계약 밖 색 값 | 개정 3에서 미룬 이유 그대로다(3절). MCP 경로도 색을 `STRICT_HEX_PATTERN`과 액션 처리기의 0\~255 검사를 거쳐 넘긴다 |
| [core-document] `composite.ts:35` 알파 0인데 RGB가 남음 | 개정 3에서 미룬 이유 그대로다. MCP `read_pixel_map`·`pixel_read`의 합성 읽기도 같은 함수라 앱 안에서 값이 일관된다 |
| [io-png] `png.ts:86` 모자란 마지막 행을 0으로 채움 | 개정 3에서 미룬 이유 그대로다. MCP `project_open`이 읽는 셀 PNG도 encode가 만든 것이다. 외부 PNG를 읽는 기능을 넣을 때 고친다 |
| [render-viewport] `viewport.ts:88` 비율 1.25에서 줌 1 축소 앵커 | 개정 3에서 미룬 이유 그대로다(계약 허용 범위). MCP는 화면 좌표를 쓰지 않는다 |
| [tools-paint] `eyedropper.ts:17` 반투명 레이어에서 스포이트가 알파 128 색을 집음 | MCP와 관계없는 명세 동작이다(F-eyedropper: 합성 색을 그대로 집는다). 바꾸려면 통과 항목 tools-paint와 명세를 고쳐야 한다. 레이어 불투명도를 쓰는 작업이 드물고, 내보내기 대화상자가 반투명 경고를 낸다. 반투명 내보내기를 다시 검증할 때 composite.ts 메모와 함께 정한다 |
| [core-actions] `actions.ts:208` notice seq가 clear 뒤에도 이어짐 | 개정 3에서 미룬 이유 그대로다. 개정 6의 `noticeSeq` 비교는 이 동작(clear 뒤에도 늘어나는 순번)에 기대므로 오히려 지금 구현이 맞다. 계약 `Notice` 주석이 이미 "알림마다 1씩"이다 |
| [fix-io-filenames] `io/types.ts:18` Chrome이 바꾸는 문자(앞의 `~`, Cf 범주, C1 제어 문자, ZWJ)가 계약보다 넓음 | MCP와 관계없다. MCP 파일 도구는 사용자가 준 경로에 직접 쓰고 `export_sheet`가 `meta.image`를 실제 파일 이름으로 바꿔 쓴다(D54). 화면 내려받기에서 이 문자로 시작하거나 이 문자를 담은 이름일 때만 생긴다. `FILE_NAME_UNSAFE_CHARS`를 넓히면 통과 항목 fix-io-filenames와 그 테스트를 고쳐야 해 다음 io 개정에서 함께 고친다 |
