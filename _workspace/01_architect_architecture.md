# 픽셀 에디터 아키텍처

- 작성: editor-architect, 2026-10-13
- 계획 개정: 4 (`_workspace/01_architect_plan.json`, 웨이브 9개·항목 29개, 2026-10-14 개정)
- 계약 변경 요청 처리 기록: `_workspace/01_architect_contract_decisions.md`
- 제품 명세: `_workspace/01_architect_spec.md`

## 1. 기술 구성

| 항목 | 선택 | 비고 |
| --- | --- | --- |
| 언어 | TypeScript 7.0.2, strict | 오류 출력 형식(`파일(줄,열): error TS코드: 내용`)을 editor-design 9절 절차로 확인했다(2026-10-13 개정 2에서 다시 확인). `src/__format_probe__.ts`에 `export const x: number = 'a';`를 넣으면 `check-module.mjs`가 "소유 파일 오류 1건"(`TS2322`)을 출력한다. 확인 뒤 파일을 지웠다 |
| 번들러·개발 서버 | Vite 8.3.4 | `npm run dev`, `npm run build` |
| 테스트 | Vitest 5.0.4, 환경 node | `vite.config.ts`의 `test.include`: `src/**/*.test.ts`, `_workspace/qa-probes/**/*.test.ts`. `npm test`는 `vitest run src/` |
| PNG | fast-png 8.0.0 | 인코딩 결과 청크가 IHDR·IDAT·IEND뿐임을 확인했다 |
| Node 타입 | @types/node 22 | 테스트에서 `Buffer`·`node:zlib`를 비교 기준으로 쓰기 위해서다. 테스트가 아닌 `src` 코드는 Node API를 쓰지 않는다 |
| UI | 프레임워크 없는 DOM + CSS 파일 | 패널 파일이 자기 CSS 파일을 `import`한다(Vite가 번들, Vitest는 빈 모듈로 처리) |
| tsconfig | 파일 하나, 프로젝트 참조 없음, `noEmit: true`, `include: ["src"]`, `types: ["vite/client", "node"]` | `_workspace`(QA 확인용 테스트)와 `vite.config.ts`는 타입 검사 대상이 아니다. QA 확인용 테스트의 타입 오류가 웨이브 게이트를 막지 않게 하기 위해서다. `node` 타입은 테스트가 `Buffer`·`node:zlib`를 쓰기 위해 넣었고, 테스트가 아닌 `src` 코드는 Node API를 쓰지 않는다 |

`package.json` 스크립트: `dev`(vite), `build`(vite build), `typecheck`(tsc --noEmit -p tsconfig.json), `test`(vitest run src/). 구현 담당은 패키지를 설치하지 않는다. 필요한 패키지가 생기면 계약 변경 요청으로 보고한다.

## 2. 디렉터리와 파일

괄호 안은 그 파일을 만드는 계획 항목이다. `계약`은 설계자만 고치는 파일이다.

```text
index.html                  (스캐폴드, app-main이 고친다)
vite.config.ts              (스캐폴드)
tsconfig.json               (스캐폴드)
src/
├── main.ts                 진입점·조립 (app-main)
├── core/                   DOM 사용 금지
│   ├── types.ts            계약: 문서·버퍼·히스토리·상태·액션·core API
│   ├── color.ts            colorApi (core-foundation)
│   ├── buffer.ts           bufferApi (core-foundation)
│   ├── history.ts          historyApi: History·Transaction·화소 패치 명령 (core-foundation)
│   ├── document.ts         documentApi (core-document)
│   ├── composite.ts        compositeApi (core-document)
│   ├── raster.ts           rasterApi (core-raster)
│   ├── fill.ts             fillApi (core-fill-outline)
│   ├── outline.ts          outlineApi: 외곽선·색 교체 (core-fill-outline)
│   ├── commands.ts         commandsApi: 레이어·프레임·팔레트·이름 명령 (core-commands-store)
│   ├── store.ts            storeApi: EditorStore (core-commands-store)
│   ├── actions.ts          actionsApi: CoreAction 처리 (core-actions)
│   └── effects.ts          범위 외곽선·색 교체(내부 모듈, actions.ts만 사용) (core-actions)
├── tools/
│   ├── types.ts            계약: Tool·ToolContext·PointerInput
│   ├── pen.ts              createPenTool·createEraserTool (tools-paint)
│   ├── bucket.ts           createFillTool (tools-paint)
│   ├── eyedropper.ts       createEyedropperTool (tools-paint)
│   ├── shapes.ts           createLineTool·createRectTool·createEllipseTool (tools-shape-select)
│   ├── select.ts           createSelectTool·createMoveTool (tools-shape-select)
│   └── registry.ts         toolRegistryApi (app-main)
├── render/
│   ├── types.ts            계약: CanvasMetrics·ViewLayout·Renderer·Onion·CANVAS_COLORS
│   ├── viewport.ts         viewportApi, DOM 사용 금지 (render-viewport)
│   ├── onion.ts            onionApi, DOM 사용 금지 (render-canvas)
│   └── renderer.ts         rendererApi, 캔버스 사용 (render-canvas)
├── io/                     DOM 사용 금지
│   ├── types.ts            계약: PNG·base64·내보내기·프로젝트·팔레트 파일
│   ├── png.ts              pngApi (io-png)
│   ├── base64.ts           base64Api (io-png)
│   ├── export.ts           exportApi (io-export)
│   ├── project.ts          projectApi (io-project-palette, 개정 3 수정 fix-io-filenames)
│   ├── palette-files.ts    paletteFilesApi (io-project-palette)
│   └── filename.ts         fileNameApi: 파일 이름 줄기 (개정 3 fix-io-filenames)
├── ui/
│   ├── types.ts            계약: Panel·Dispatch·DialogApi·DEFAULT_KEYMAP·입력·공통 스타일 이름(UI_THEME_VARS·UI_CLASSES)·UI_DATA_ATTRS·UI_ELEMENT_IDS
│   ├── shell.ts, shell.css shellApi·createMenubar, 테마 변수 지정·공통 클래스 모양 (ui-shell)
│   ├── toolbar.ts          createToolbar (ui-shell)
│   ├── statusbar.ts        createStatusbar (ui-shell)
│   ├── color-panel.ts      createColorPanel (ui-color-palette)
│   ├── palette-panel.ts, palette.css  createPalettePanel (ui-color-palette)
│   ├── layers-panel.ts     createLayersPanel (ui-layers-timeline)
│   ├── timeline-panel.ts, timeline.css createTimelinePanel (ui-layers-timeline)
│   ├── dialog.ts, dialog.css  dialogsApi (ui-dialogs)
│   ├── new-document-dialog.ts, export-dialog.ts  대화상자 본문 (ui-dialogs)
│   ├── preview-panel.ts, preview.css  createPreviewPanel (ui-preview-effects)
│   ├── effects-panel.ts    createEffectsPanel (ui-preview-effects)
│   ├── keymap.ts           keymapApi (ui-input)
│   └── canvas-input.ts     canvasInputApi (ui-input)
├── app/
│   ├── types.ts            계약: 파일 액션·브라우저 파일·자동 저장·디스패처
│   ├── file-actions.ts     fileActionsApi (app-file-actions)
│   ├── browser-files.ts    browserFilesApi (app-file-actions)
│   ├── autosave.ts         autosaveApi, DOM 사용 금지 (app-file-actions)
│   └── dispatcher.ts       dispatcherApi (app-main)
└── debug/
    ├── types.ts            계약: PxeDebugApi·DebugDeps·DEBUG_RUN_BLOCKED_TYPES
    └── hook.ts             debugApi (debug-hook)
```

테스트 파일은 각 항목의 `tests`에 적힌 이름으로 같은 폴더에 둔다.

## 3. 데이터 모델

정확한 정의는 `src/core/types.ts`다.

- `RGBA`: premultiply하지 않은 0~255 정수 네 개. 색 비교는 네 값 완전 일치
- `HexColor`: 소문자 `#rrggbb`(알파 255) 또는 `#rrggbbaa`. 파일·UI·디버그 훅에서 쓰는 문자열 형식
- `PixelBuffer`: `{width, height, data: Uint8ClampedArray}`, 행 우선 RGBA
- `Cel`: 셀 화소 데이터. `PixelBuffer`와 같은 형식의 별칭이다. 합성 결과처럼 셀이 아닌 버퍼는 `PixelBuffer`로 부른다
- `PixelDocument`: `name`, `width`·`height`(문서를 만든 뒤 바뀌지 않음), `palette: RGBA[]`, `layers: Layer[]`(0번이 맨 아래), `frames: Frame[]`(배열 순서가 재생 순서), `tags: Tag[]`(MVP에서는 빈 배열)
- `Layer`: `id`('l1' 형식), `name`, `visible`, `opacity`(0~1), `cels: Map<FrameId, Cel>`
- `Frame`: `id`('f1' 형식), `duration`(ms 정수, 10~65535)
- 셀 저장은 조밀하다: 모든 레이어가 모든 프레임에 대해 투명 버퍼라도 가진다. 프레임을 추가·복제·삭제하는 명령이 모든 레이어의 `cels`를 함께 고친다. 셀 키 문자열 형식을 여러 모듈이 맞출 필요가 없도록 셀을 레이어 객체 안 Map에 둔다
- 용어표(`pixel-art-domain` 6절) 대응: 문서 `PixelDocument`, 레이어 `Layer`, 프레임 `Frame`, 셀 `Cel`, 획 `Stroke`(도구가 연 `Transaction` 하나, 디버그 훅 `stroke`), 태그 `Tag`, 외곽선 `Outline*`(`OutlineOptions`·`OutlineSettings`), 스프라이트 시트 `SpriteSheet`(`SpriteSheetOptions`·`SpriteSheetLayout`). 잔상 `Afterimage`는 다음 단계 기능이라 아직 타입이 없다
- `EditorState`: 문서 + 편집 상태(도구, 도구 옵션, 주·보조 색, 활성 레이어 id, 활성 프레임 인덱스, 선택 영역, 보기, 어니언 스킨, 미리보기, 효과 설정, hover, 알림, dirty, revision). 활성 레이어는 순서가 바뀌어도 유지되도록 id로, 활성 프레임은 UI 표시("3/6")에 맞춰 인덱스로 둔다

## 4. 상태 흐름

한 방향으로 흐른다.

```text
포인터·키·버튼·디버그 훅
  → Dispatch(app/dispatcher.ts)
      ├─ FileAction → app/file-actions.ts → (대화상자·파일) → CoreAction dispatch
      └─ CoreAction → core/actions.ts
            ├─ 문서 변경: commandsApi 명령 → history.execute
            │            또는 history.beginTransaction → 셀 수정 → commit
            └─ 그 밖의 상태: store.set
  포인터(캔버스) → ui/canvas-input.ts → Tool.down/move/up(ToolContext)
            → history.beginTransaction → tx.cel 수정 → ctx.invalidate()(진행 중 알림) → commit(획 끝)
  history.onChange → store(revision+1, dirty, 불변 조건) → StoreChange 알림
  store.subscribe → 패널 update, requestAnimationFrame 렌더(renderer.render), 자동 저장
```

규칙:

1. 문서(`PixelDocument`)는 `Command.apply/revert`와 활성 `Transaction`의 셀 버퍼로만 바뀐다. 도구·UI·디버그 훅은 셀을 직접 고치지 않는다.
2. 획은 트랜잭션 하나다. 도구는 진행 중 실제 셀 버퍼를 고치고(스냅샷은 트랜잭션이 보관), `ctx.invalidate()`로 화면만 다시 그리게 한다. 이 알림은 `live: true`이고 revision을 올리지 않는다. 획을 떼면 commit이 바뀐 영역만 담은 명령 하나를 기록한다. 취소(Esc, pointercancel, 포인터 캡처 잃음, 창 포커스 잃음)는 스냅샷으로 되돌린다.
3. 도형 도구는 포인터가 움직일 때마다 `tx.restore()`로 스냅샷을 되돌린 뒤 새 도형을 칠한다. 렌더러는 별도 미리보기 층 없이 문서만 그린다.
4. 히스토리는 활성 트랜잭션이 있을 때 execute·undo·redo·beginTransaction이 불리면 먼저 그 트랜잭션을 취소한다. 그래서 획 도중 단축키로 실행 취소해도 문서가 어긋나지 않는다. 도구는 자기 트랜잭션이 비활성이 되면 이후 포인터 이벤트를 무시한다.
5. 저장소는 히스토리 알림을 받을 때마다 불변 조건(활성 프레임 범위, 활성 레이어 존재, 선택 영역을 문서 안으로)을 맞춘 뒤 알린다. 실행 취소로 레이어·프레임이 사라져도 활성 값이 유효하다.
6. 새 문서·열기·복원은 `store.replaceDocument`로 히스토리를 새로 만든다. 이 변경은 실행 취소 대상이 아니다. 알림의 `doc.kinds`에 `'replace'`가 있으면 조립 코드가 화면 맞춤 줌을 다시 계산한다. 자동 저장 복원은 이어서 `store.markDirty()`로 저장 안 됨 상태를 표시한다(개정 3, 알림 keys `{'dirty'}`, revision은 그대로).
7. 미리보기 재생은 미리보기 패널 안에서만 프레임을 넘긴다. `activeFrame`은 바꾸지 않는다.
8. 자동 저장은 revision이 오른 알림에만 반응한다. 시작할 때 이전 기록이 있으면 복원 배너의 [복원]·[버리기]가 끝난 뒤(`hideBanner`) 시작한다. 쓸 시점에 트랜잭션이 진행 중이면 미룬다(개정 3).
9. `history.undo`·`redo`가 활성 트랜잭션을 취소할 때는 알림이 없다. `actionsApi`가 `edit.undo`·`edit.redo` 앞에서 획을 취소하고 `notifyLivePixels`를 불러 화면을 갱신한다(`actions.ts`의 ENDS_STROKE).

## 5. 계약 파일과 내보내기 규칙

계약 파일 7개: `src/core/types.ts`, `src/tools/types.ts`, `src/render/types.ts`, `src/io/types.ts`, `src/ui/types.ts`, `src/app/types.ts`, `src/debug/types.ts`. 타입·인터페이스·상수만 있고, 어떤 항목의 `owns`에도 들어가지 않는다.

구현 파일은 계약의 인터페이스 타입으로 상수를 내보낸다. 이렇게 하면 함수 하나를 빠뜨리거나 시그니처가 다를 때 생산자 항목의 자체 검사(타입 검사)에서 바로 오류가 난다. 다른 모듈은 아래 표의 이름만 가져다 쓴다. 생산자 파일이 테스트용으로 다른 이름을 더 내보내도 되지만, 다른 모듈은 그 이름을 쓰지 않는다.

| 파일 | 내보내는 이름 | 계약 타입 | 항목 |
| --- | --- | --- | --- |
| src/core/color.ts | `colorApi` | `ColorApi` | core-foundation |
| src/core/buffer.ts | `bufferApi` | `BufferApi` | core-foundation |
| src/core/history.ts | `historyApi` | `HistoryApi` | core-foundation |
| src/core/document.ts | `documentApi` | `DocumentApi` | core-document |
| src/core/composite.ts | `compositeApi` | `CompositeApi` | core-document |
| src/core/raster.ts | `rasterApi` | `RasterApi` | core-raster |
| src/core/fill.ts | `fillApi` | `FillApi` | core-fill-outline |
| src/core/outline.ts | `outlineApi` | `OutlineApi` | core-fill-outline |
| src/core/commands.ts | `commandsApi` | `CommandsApi` | core-commands-store |
| src/core/store.ts | `storeApi` | `StoreApi` | core-commands-store |
| src/core/actions.ts | `actionsApi` | `ActionsApi` | core-actions |
| src/tools/pen.ts | `createPenTool`, `createEraserTool` | `ToolFactory` | tools-paint |
| src/tools/bucket.ts | `createFillTool` | `ToolFactory` | tools-paint |
| src/tools/eyedropper.ts | `createEyedropperTool` | `ToolFactory` | tools-paint |
| src/tools/shapes.ts | `createLineTool`, `createRectTool`, `createEllipseTool` | `ToolFactory` | tools-shape-select |
| src/tools/select.ts | `createSelectTool`, `createMoveTool` | `ToolFactory` | tools-shape-select |
| src/tools/registry.ts | `toolRegistryApi` | `ToolRegistryApi` | app-main |
| src/render/viewport.ts | `viewportApi` | `ViewportApi` | render-viewport |
| src/render/onion.ts | `onionApi` | `OnionApi` | render-canvas |
| src/render/renderer.ts | `rendererApi` | `RendererApi` | render-canvas |
| src/io/png.ts | `pngApi` | `PngApi` | io-png |
| src/io/base64.ts | `base64Api` | `Base64Api` | io-png |
| src/io/export.ts | `exportApi` | `ExportApi` | io-export |
| src/io/project.ts | `projectApi` | `ProjectApi` | io-project-palette |
| src/io/palette-files.ts | `paletteFilesApi` | `PaletteFilesApi` | io-project-palette |
| src/io/filename.ts | `fileNameApi` | `FileNameApi` | fix-io-filenames(개정 3) |
| src/ui/shell.ts | `shellApi`, `createMenubar` | `ShellApi`, `PanelFactory` | ui-shell |
| src/ui/toolbar.ts | `createToolbar` | `PanelFactory` | ui-shell |
| src/ui/statusbar.ts | `createStatusbar` | `PanelFactory` | ui-shell |
| src/ui/color-panel.ts | `createColorPanel` | `PanelFactory` | ui-color-palette |
| src/ui/palette-panel.ts | `createPalettePanel` | `PanelFactory` | ui-color-palette |
| src/ui/layers-panel.ts | `createLayersPanel` | `PanelFactory` | ui-layers-timeline |
| src/ui/timeline-panel.ts | `createTimelinePanel` | `PanelFactory` | ui-layers-timeline |
| src/ui/dialog.ts | `dialogsApi` | `DialogsApi` | ui-dialogs |
| src/ui/preview-panel.ts | `createPreviewPanel` | `PreviewPanelFactory` | ui-preview-effects |
| src/ui/effects-panel.ts | `createEffectsPanel` | `PanelFactory` | ui-preview-effects |
| src/ui/keymap.ts | `keymapApi` | `KeymapApi` | ui-input |
| src/ui/canvas-input.ts | `canvasInputApi` | `CanvasInputApi` | ui-input |
| src/app/file-actions.ts | `fileActionsApi` | `FileActionsApi` | app-file-actions |
| src/app/browser-files.ts | `browserFilesApi` | `BrowserFilesApi` | app-file-actions |
| src/app/autosave.ts | `autosaveApi` | `AutosaveApi` | app-file-actions |
| src/app/dispatcher.ts | `dispatcherApi` | `DispatcherApi` | app-main |
| src/debug/hook.ts | `debugApi` | `DebugApi` | debug-hook |

예: `export const colorApi: ColorApi = { parseHex, toHex, equals };`

같은 웨이브 항목끼리는 서로의 파일을 가져다 쓰지 않는다(`import`도, `reads`도 하지 않는다). 동시에 만들어지는 중이라 읽을 수 없기 때문이다.

- W1 알고리즘 항목(`core-document`, `core-raster`, `core-fill-outline`)은 `buffer.ts`를 쓰지 않고 인덱스 계산 `(y*width+x)*4`로 버퍼를 직접 읽고 쓴다.
- CSS도 같다. `ui-shell`을 뺀 W3 UI 항목 네 개(`ui-color-palette`, `ui-layers-timeline`, `ui-dialogs`, `ui-preview-effects`)는 같은 웨이브 `ui-shell`의 `shell.css`를 읽지 않는다. 공통 CSS 변수·클래스 이름은 계약 `src/ui/types.ts`의 `UI_THEME_VARS`·`UI_CLASSES`만 보고 쓰고, `ui-shell`이 그 이름 그대로 변수를 지정하고 클래스 모양을 정의한다(D21).
- W2 렌더러(`render-canvas`)는 W3가 만드는 CSS 변수를 읽지 않고 계약 `src/render/types.ts`의 `CANVAS_COLORS`를 쓴다(D22).
- W2 도구 항목은 같은 웨이브 저장소(`store.ts`)를, W3 UI 항목은 같은 웨이브 액션 처리기(`actions.ts`)를, W4 디버그 훅은 같은 웨이브 파일 액션(`file-actions.ts`)을 쓰지 않는다.
- (개정 3) R3-W1의 네 항목(raster.ts, store.ts, outline.ts, io 파일 이름)은 서로의 파일을 쓰지 않는다. store.ts를 테스트에서 import하는 UI 수정 항목은 그래서 R3-W2에 두었다. R3-W2의 도구 항목은 저장소·액션 구현을 쓰지 않고, debug-hook은 도구 파일이 생긴 뒤인 R3-W3에서 만든다.

## 6. 모듈 경계 표

QA 담당은 경계마다 생산자 파일과 소비자 파일을 함께 열어 같은 계약 타입을 같은 뜻으로 쓰는지 대조한다. "확인할 것"은 계약 주석만으로는 놓치기 쉬운 지점이다.

| # | 경계 | 생산자 파일 | 소비자 파일 | 계약 타입 | 확인할 것 |
| --- | --- | --- | --- | --- | --- |
| B1 | 색 문자열 ↔ RGBA | src/core/color.ts | src/ui/color-panel.ts, src/ui/palette-panel.ts, src/ui/effects-panel.ts, src/ui/preview-panel.ts, src/io/project.ts, src/io/palette-files.ts, src/debug/hook.ts | `ColorApi`, `RGBA`, `HexColor` | 소문자, 알파 255면 6자리·아니면 8자리, `#` 필수. palette-files.ts가 `#` 없는 hex 줄을 읽을 때 `#`을 붙여 colorApi.parseHex로 해석하는지(직접 해석한다면 결과가 같은지) |
| B2 | 셀 버퍼 연산 | src/core/buffer.ts | src/core/history.ts, src/core/commands.ts, src/core/actions.ts, src/core/effects.ts, src/tools/select.ts, src/io/export.ts, src/io/project.ts, src/ui/preview-panel.ts, src/debug/hook.ts | `BufferApi`, `PixelBuffer`, `PasteMode` | paste 'opaque-only'가 섞지 않고 덮어쓰는지, scaleNearest가 정수 배율만 받는지 |
| B3 | 문서 모델 | src/core/document.ts | src/core/commands.ts, src/core/store.ts, src/core/actions.ts, src/io/project.ts, src/debug/hook.ts | `DocumentApi`, `PixelDocument`, `Layer`, `Frame` | 레이어 0번이 맨 아래인지, 모든 레이어가 모든 프레임 셀을 가지는지(validate) |
| B4 | 레이어 합성 | src/core/composite.ts | src/tools/eyedropper.ts, src/render/onion.ts, src/render/renderer.ts, src/ui/preview-panel.ts, src/io/export.ts, src/debug/hook.ts | `CompositeApi` | 숨긴 레이어 제외, 불투명도 적용, 셀을 바꾸지 않는지 |
| B5 | 도구 → 히스토리 | src/tools/pen.ts, src/tools/bucket.ts, src/tools/shapes.ts, src/tools/select.ts | src/core/history.ts | `Tool`, `ToolContext`, `History`, `Transaction` | 화소를 바꾸는 모든 도구가 트랜잭션을 거치는지, 획 하나가 commit 하나인지, cancel·밖에서 취소된 트랜잭션에서 셀이 되돌아가는지 |
| B6 | 히스토리 → 저장소 | src/core/history.ts | src/core/store.ts | `HistoryListener`, `DocChange`, `StoreChange` | 알림마다 revision이 한 번만 오르는지, 실행 취소 뒤 활성 레이어·프레임이 유효한지 |
| B7 | 명령 생성 → 액션 | src/core/commands.ts | src/core/actions.ts | `CommandsApi`, `Command` | null 반환(바꿀 것 없음)을 액션이 ok 결과로 처리하는지, 명령을 만든 즉시 execute하는지 |
| B8 | 외곽선·색 교체 → 범위 적용 | src/core/outline.ts | src/core/effects.ts | `OutlineApi`, `OutlineOptions`, `EffectScope` | 셀마다 스냅샷 판정, 범위 전체가 트랜잭션 하나, clipped 합산 |
| B9 | 래스터 → 도구 | src/core/raster.ts | src/tools/pen.ts, src/tools/shapes.ts | `RasterApi`, `PlotOptions`, `PixelPerfectFilter` | `mirrorAxis2`(null이면 대칭 없음)와 `ToolOptions.symmetryAxis2`(null이면 가운데)의 뜻 차이를 도구가 올바르게 바꾸는지. 펜이 `createPixelPerfect(mirrorAxis2)`에 plot·restore와 같은 값을 넘기는지, PlotOptions를 down에서 정해 획 동안 고정하는지(개정 3) |
| B10 | 채우기 → 도구 | src/core/fill.ts | src/tools/bucket.ts | `FillApi`, `FillOptions` | 같은 색이면 commit이 기록을 남기지 않는지 |
| B11 | 액션 처리 | src/core/actions.ts | src/app/dispatcher.ts, src/main.ts(ToolContext.dispatch) | `ActionsApi`, `CoreAction`, `ActionResult` | switch가 모든 type을 처리하는지(never 검사), 예외를 밖으로 던지지 않는지 |
| B12 | 디스패처 | src/app/dispatcher.ts | src/ui/*.ts 패널, src/ui/keymap.ts, src/ui/canvas-input.ts, src/debug/hook.ts, src/main.ts | `Dispatch`, `Action`, `FILE_ACTION_TYPES` | FileAction만 파일 처리기로 가는지 |
| B13 | 파일 액션 | src/app/file-actions.ts | src/app/dispatcher.ts | `FileActionHandler`, `FileAction` | 대화상자 취소 시 ok false, 문서를 바꾸지 않는지 |
| B14 | 저장소 → 패널·렌더 | src/core/store.ts(`markDirty` 포함, 개정 3) | src/ui/shell.ts, src/ui/toolbar.ts, src/ui/statusbar.ts, src/ui/color-panel.ts, src/ui/palette-panel.ts, src/ui/layers-panel.ts, src/ui/timeline-panel.ts, src/ui/preview-panel.ts, src/ui/effects-panel.ts, src/main.ts | `EditorStore`, `StoreChange`, `Panel` | 패널이 알림을 구독해 다시 그려지는지, 패널이 상태를 직접 바꾸지 않고 dispatch만 하는지, live 알림에도 화면이 갱신되는지, `keys.has('dirty')`를 저장 상태 변화로 읽지 않고 `state.dirty` 값을 쓰는지, markDirty 알림(keys `{'dirty'}`) 뒤 메뉴 막대 `*`가 보이는지 |
| B15 | 문서 → 렌더러 | src/core/types.ts(EditorState), src/core/composite.ts | src/render/renderer.ts | `EditorState`, `Renderer`, `RenderOverlay` | 레이어 순서·숨김·불투명도, activeFrame 인덱스, 어니언 스킨이 셀을 바꾸지 않는지 |
| B16 | 입력 → 화소 좌표 | src/render/viewport.ts, src/render/renderer.ts(metrics, canvasMetricsFor, deviceEdge) | src/ui/canvas-input.ts, src/debug/hook.ts, src/main.ts(fitViewPatch) | `ViewportApi`, `CanvasMetrics`, `ViewLayout`, `LAYOUT_UNITS_PER_DEVICE_PX` | 줌·팬·CSS 대 장치 비율을 모두 반영하는지, Math.floor인지, 디버그 훅 pixelToClient와 입력 변환이 같은 식인지. (개정 4) `renderer.metrics()`가 getBoundingClientRect 값을 그대로 넣지 않고 syncSize와 같은 장치 화소 경계 E로 left·top·cssWidth·cssHeight를 구하는지, clientToPixel·zoomAt이 장치 좌표를 1/64 격자에 맞춘 뒤 floor하는지, 실측 브라우저 화면(`r4-pointer-sweep.mjs`)에서 정수 장치 화소 위치의 hover가 그려진 화소와 같은지 |
| B17 | 줌 단계 | src/core/actions.ts(view.zoomIn·zoomOut) | src/render/viewport.ts(stepZoom) | `ZOOM_LEVELS`, `ViewState` | 두 곳의 다음·이전 단계 규칙이 같은지, pan 단위가 장치 화소인지 |
| B18 | 단축키 → 액션 | src/ui/types.ts(DEFAULT_KEYMAP) | src/ui/keymap.ts, src/ui/canvas-input.ts(pointerTool) | `KeyBinding`, `KeyEventLike`, `PointerModifiers` | `KeyboardEvent.code` 기준 비교이고 `key`를 읽지 않는지, 같은 키 중복 없음, 입력칸에서 무시, 캔버스 끌기 중과 대화상자가 열린 동안(`DialogApi.isOpen`) 무시, Alt만 눌렀을 때만 스포이트로 바뀌고 Alt+N 같은 조합은 표가 처리하는지 |
| B19 | 도구 등록부 | src/tools/registry.ts | src/ui/canvas-input.ts, src/debug/hook.ts, src/main.ts | `ToolRegistry`, `ALT_EYEDROPPER_TOOLS` | 모든 ToolId에 도구가 있고 tool.id가 키와 같은지 |
| B20 | 어니언 스킨 | src/render/onion.ts | src/render/renderer.ts | `OnionApi`, `OnionLayer` | 먼 프레임부터 그리는지, 범위 밖 프레임을 건너뛰는지 |
| B21 | PNG | src/io/png.ts | src/io/export.ts, src/io/project.ts | `PngApi` | 색 보정 청크 없음, 반투명 RGB 보존 |
| B22 | base64 | src/io/base64.ts | src/io/project.ts, src/debug/hook.ts | `Base64Api` | 표준 알파벳과 '=' 채움 |
| B23 | 문서 → 내보내기 | src/core/composite.ts, src/core/buffer.ts, src/io/filename.ts | src/io/export.ts | `ExportApi`, `SpriteSheetOptions`, `SpriteSheet`, `AsepriteSheetJson` | 숨긴 레이어 제외, 배율 적용, JSON 좌표와 PNG 배치·meta.size 일치 |
| B24 | 내보내기 → 사용처 | src/io/export.ts | src/app/file-actions.ts, src/ui/export-dialog.ts(sheetLayout), src/debug/hook.ts | `ExportApi`, `ExportedFile` | 대화상자의 결과 크기 표시와 실제 PNG 크기가 같은지 |
| B25 | 저장 ↔ 불러오기 | src/io/project.ts | src/app/file-actions.ts, src/app/autosave.ts, src/debug/hook.ts | `ProjectApi`, `ProjectFileV1` | 왕복 후 화소·레이어·프레임·팔레트·이름이 같은지, 높은 버전 거부 |
| B26 | 팔레트 파일 | src/io/palette-files.ts | src/app/file-actions.ts, src/debug/hook.ts | `PaletteFilesApi`, `PaletteParseResult` | 중복 제거 수, 알파 버림 |
| B27 | 대화상자 | src/ui/dialog.ts | src/app/file-actions.ts, src/main.ts(isOpen을 단축키 isBusy에 연결) | `DialogApi` | 취소가 null·false로 끝나는지, 브라우저 기본 대화상자를 쓰지 않는지, 첫 초점이 select인 내보내기 대화상자에서 Enter가 확인인지(개정 3) |
| B28 | 브라우저 파일 | src/app/browser-files.ts | src/app/file-actions.ts(main.ts가 주입) | `BrowserFiles` | 내려받기 파일 이름·MIME |
| B29 | 자동 저장 | src/app/autosave.ts | src/main.ts, src/app/file-actions.ts | `AutosaveApi`, `AutosaveRecord`, `StorageLike`, `FileActionDeps.hideBanner` | live·markDirty 알림에 쓰지 않는지, 트랜잭션 진행 중에는 미루는지, 저장 예외를 삼키는지, main.ts가 이전 기록이 있으면 `hideBanner` 뒤에만 start하는지(개정 3) |
| B30 | 화면 영역 | src/ui/shell.ts | src/main.ts | `ShellApi`, `ShellRegions`, `UI_REGION_IDS` | 영역 id |
| B31 | 미리보기 재생 위치 | src/ui/preview-panel.ts | src/debug/hook.ts(main.ts가 previewFrame으로 연결) | `PreviewPanel.currentFrame` | 재생 중 값이 프레임 시간대로 바뀌는지 |
| B32 | 디버그 훅 | src/debug/hook.ts | src/main.ts(설치), QA·UX 브라우저 자동화 | `DebugApi`, `PxeDebugApi`, `DebugDeps`, `DEBUG_RUN_BLOCKED_TYPES` | 개발 모드에서만 설치, 배포 빌드에 없음, `stroke`가 `deps.tools`의 도구 객체와 `deps.toolContext`를 거치는지(main.ts가 캔버스 입력과 같은 객체를 넘기는지), `run`이 차단 목록 액션을 dispatch하지 않는지, 파일 입출력 함수가 파일 선택 창·대화상자를 열지 않는지 |
| B33 | 공통 스타일 이름 | src/ui/types.ts(UI_THEME_VARS·UI_CLASSES)를 적용하는 src/ui/shell.ts(mount에서 변수 지정), src/ui/shell.css(클래스 모양) | src/ui/palette.css, src/ui/timeline.css, src/ui/dialog.css, src/ui/preview.css와 각 패널 TS(toolbar.ts, statusbar.ts, color-panel.ts, palette-panel.ts, layers-panel.ts, timeline-panel.ts, dialog.ts, new-document-dialog.ts, export-dialog.ts, preview-panel.ts, effects-panel.ts), src/main.ts(배너) | `UI_THEME_VARS`, `UI_CLASSES` | CSS 파일의 `var(--pxe-…)`가 모두 계약 키인지, 어떤 CSS 파일도 `--pxe-` 변수 값을 다시 정의하지 않는지, shell.css에 UI_CLASSES의 모든 클래스 선택자가 있는지, 변수를 `#app`이 아니라 문서 루트에 지정해 body에 붙은 대화상자에도 적용되는지 |
| B34 | 캔버스 공통 색 | src/render/types.ts(CANVAS_COLORS·CHECKER_CELL_PX) | src/render/renderer.ts, src/ui/preview-panel.ts, src/ui/types.ts(UI_THEME_VARS가 값을 가져다 씀) | `CANVAS_COLORS`, `CHECKER_CELL_PX` | 렌더러가 CSS 변수·getComputedStyle을 읽지 않는지, 편집 캔버스와 미리보기의 체커보드 색이 같은지 |
| B36 | 파일 이름 줄기(개정 3) | src/io/filename.ts | src/io/export.ts, src/io/project.ts, src/app/file-actions.ts(palette.export), src/ui/export-dialog.ts(프레임 이름 안내) | `FileNameApi`, `FILE_NAME_UNSAFE_CHARS` | 모든 파일 이름·`meta.image`·`frames[].filename`이 같은 줄기를 쓰는지, 소비자가 따로 이름을 거르지 않는지(file-actions의 옛 baseName이 지워졌는지), 문서 이름 표시는 바꾸지 않는지 |
| B37 | 미리보기 CSS 크기(개정 3) | src/core/types.ts(`PreviewSettings.scale` 주석) | src/ui/preview-panel.ts | `PreviewSettings` | canvas.width는 문서 × scale 그대로이고 CSS 크기만 × max(1, round(dpr)) ÷ dpr인지, 창 크기·배율이 바뀌면 다시 계산하는지 |
| B35 | 자동화용 속성과 요소 id | src/ui/types.ts(UI_DATA_ATTRS·UI_ELEMENT_IDS) | 패널 TS 전부, src/main.ts(편집 캔버스 id, 배너 버튼), src/ui/preview-panel.ts(미리보기 캔버스 id), QA·UX 브라우저 자동화 | `UI_DATA_ATTRS`, `UI_ELEMENT_IDS` | `data-action` 값이 실제 Action type인지, `data-frame`이 0부터 센 인덱스인지, 두 캔버스 id가 계약 값과 같은지 |

## 7. 좌표와 렌더링 규칙

- 줌(`ViewState.zoom`)은 문서 화소 하나가 차지하는 장치 화소 수이고 `ZOOM_LEVELS`의 정수 값만 쓴다. CSS 화소가 아니라 장치 화소를 기준으로 삼아 `devicePixelRatio`가 1.25·1.5인 화면에서도 모든 화소가 같은 크기로 그려진다.
- `pan`도 장치 화소 단위 정수다. 문서 왼쪽 위 장치 좌표는 `originX = floor((deviceWidth - width*zoom)/2) + panX`(Y도 같다).
- 클라이언트 좌표 → 화소(개정 4): 장치 좌표 `d = (clientX - left) * deviceWidth / cssWidth`를 `Math.round(d * 64) / 64`로 1/64 장치 화소 격자에 맞춘 뒤 `x = floor((d - originX) / zoom)`. 비율은 viewport가 `devicePixelRatio`를 따로 받지 않고 `CanvasMetrics`의 두 크기 비율로 구한다.
- `CanvasMetrics`(개정 4)는 getBoundingClientRect 값이 아니라 브라우저가 캔버스를 그리는 장치 화소 상자다. 장치 화소 경계 `E(c) = round(round(c * dpr * 64) / 64)`로 `left = E(rect.left) / dpr`, `cssWidth = (E(rect.right) - E(rect.left)) / dpr`(세로도 같다), `deviceWidth = canvas.width`다. 버퍼 크기(`syncSize`)도 같은 E로 정하므로 syncSize 뒤에는 버퍼 행 j가 장치 줄 `E(rect.top) + j`에 1:1로 놓이고, 장치 좌표는 `clientY * dpr - E(rect.top)`이 된다. 캔버스 위치·크기가 소수 CSS 화소일 때 getBoundingClientRect 값을 그대로 쓰면 이 값과 최대 0.5 장치 화소 달라 첫 장치 화소 줄에서 앞 화소가 칠해졌다(N5).
- 가운데 기준 확대(키보드): `pan' = round(pan * z'/z)`. 포인터 기준 확대(휠): `viewportApi.zoomAt`.
- 편집 캔버스와 미리보기 캔버스는 `style.imageRendering = 'pixelated'`이고, 그릴 때마다 `ctx.imageSmoothingEnabled = false`를 다시 지정한다.
- 화면 표시용 확대는 `drawImage` 정수 배율, 내보내기 확대는 `bufferApi.scaleNearest`다. 둘 다 결과 (X,Y) = 원본 (floor(X/s), floor(Y/s))이다.
- `getImageData`로 되읽은 값은 어디서도 원본으로 쓰지 않는다.

## 8. 디버그 훅 API

`import.meta.env.DEV`일 때만 `main.ts`가 `import('./debug/hook')`로 `window.__pxe`를 설치한다. 정확한 시그니처는 `src/debug/types.ts`의 `PxeDebugApi`다. 색은 모두 `colorApi.toHex` 형식이고 투명은 `#00000000`이다. editor-design 6절의 최소 기능을 모두 담는다.

| 함수 | 용도 | 반환 |
| --- | --- | --- |
| `summary()` | 크기, 레이어·프레임 목록, 활성 레이어·프레임, 도구와 옵션, 주·보조 색, 팔레트, 선택 영역, 보기, 어니언 스킨, 미리보기(재생 여부·현재 프레임·배율·배경), 실행 취소·다시 실행 깊이, dirty, revision, 알림, 커서 미리보기 화소(`hover`) | `DebugSummary` |
| `getPixel(x, y, at?)` | 셀 화소(`at.layer`는 아래부터 인덱스 또는 id, `at.frame`은 인덱스, 생략 시 활성) | `HexColor \| null` |
| `getCompositePixel(x, y, frame?)` | 보이는 레이어 합성 결과 화소 | `HexColor \| null` |
| `celHash(at?)` | 셀 해시(실행 취소 전후 비교) | `string` |
| `celCopy(at?)` | 셀 사본 | `{width, height, data: number[]}` |
| `alphaStats(at? \| 'composite')` | 알파 0·255·그 밖의 화소 수 | `AlphaStats` |
| `colorCounts(at? \| 'all')` | 색별 화소 수(투명 제외), 'all'은 모든 셀 합계 | `Record<string, number>` |
| `pixelToClient(x, y)` | 화소 중심의 클라이언트 좌표(자동화 클릭 위치) | `{x, y}` |
| `run(action)` | UI와 같은 디스패처로 액션 실행. `DEBUG_RUN_BLOCKED_TYPES`(`file.new`, `file.open`, `file.save`, `file.exportPng`, `file.exportSheet`, `palette.import`, `palette.export`)는 실행하지 않고 ok false와 대신 쓸 함수 이름을 돌려준다 | `Promise<ActionResult>` |
| `stroke(tool, points, opts?)` | 도구 `tool`의 실제 객체 down·move·up을 불러 획 긋기. 셀 버퍼를 직접 쓰지 않고 도구·트랜잭션·히스토리를 거친다. 상태의 `tool`은 바꾸지 않는다(`opts.button`, `opts.shift`) | `ActionResult` |

파일 입출력 전용 함수: 파일 선택 창·대화상자·내려받기 없이 데이터만 주고받는다. UI 액션(`file.*`)은 파일 선택 창이나 응답을 기다리는 DOM 대화상자를 열어 자동화를 멈추게 하므로 쓰지 않는다.

| 함수 | 용도 | 반환 |
| --- | --- | --- |
| `exportPng(opts?)` | 프레임 PNG(`exportApi.png` 결과)의 base64 | `string` |
| `exportSheet(opts?)` | 스프라이트 시트 PNG(base64)와 JSON 데이터 | `{png, json}` |
| `savePalette(format)` | 팔레트 파일 텍스트(.hex·.gpl) | `string` |
| `loadPalette(text, format)` | 팔레트 파일 텍스트를 읽어 `palette.set`으로 적용(실행 취소 가능) | `ActionResult` |
| `saveProject()` | 프로젝트 파일 텍스트(상태를 바꾸지 않는다) | `string` |
| `loadProject(text)` | 프로젝트 파일 텍스트를 읽어 `document.replace`로 적용. 실패하면 문서를 바꾸지 않고 ok false | `ActionResult` |

캔버스 설정 확인(P1)은 계약 `UI_ELEMENT_IDS`의 id로 요소를 찾는다: 편집 캔버스 `document.getElementById('pxe-canvas')`, 미리보기 캔버스 `document.getElementById('pxe-preview-canvas')`.

자주 쓰는 호출 예(액션 전체 목록은 계약 `CoreAction`):

```js
await __pxe.run({ type: 'document.new', options: { width: 32, height: 32 } })
await __pxe.run({ type: 'palette.add', color: { r: 8, g: 248, b: 248, a: 255 } })
await __pxe.run({ type: 'tool.select', tool: 'pen' })
__pxe.stroke('pen', [{ x: 4, y: 4 }, { x: 9, y: 9 }])
__pxe.stroke('rect', [{ x: 2, y: 2 }, { x: 12, y: 20 }], { button: 2 })
await __pxe.run({ type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: { r: 8, g: 8, b: 8, a: 255 } }, scope: 'cel' })
await __pxe.run({ type: 'frame.duplicate' })
await __pxe.run({ type: 'frame.setDuration', ms: 100 })
await __pxe.run({ type: 'preview.set', patch: { background: { kind: 'color', color: { r: 8, g: 24, b: 24, a: 255 } }, scale: 2 } })
await __pxe.run({ type: 'colorReplace.apply', from: { r: 8, g: 248, b: 248, a: 255 }, to: { r: 200, g: 8, b: 248, a: 255 }, scope: 'all' })
const { png, json } = __pxe.exportSheet({ scale: 1 })
__pxe.loadPalette(__pxe.savePalette('gpl'), 'gpl')
```

## 9. UI 규칙

- 패널은 `PanelFactory(ctx)`로 만들고 `el`을 조립 코드가 영역에 붙인다. `update(state, null)`이 처음 한 번 불리고, 그 뒤 저장소 알림마다 `update(state, change)`가 불린다. 패널은 `change.keys`와 `change.doc.kinds`로 관계없는 알림을 건너뛴다.
- 패널은 상태를 직접 바꾸지 않고 `ctx.dispatch`만 부른다. 자동화가 요소를 찾을 수 있게 계약 `UI_DATA_ATTRS`의 속성을 붙인다: 버튼은 `data-action`(Action type), 도구 버튼은 `data-tool`, 견본은 `data-index`, 레이어 행은 `data-layer-id`, 프레임 칸은 `data-frame`(0부터 센 인덱스).
- 공통 스타일 이름은 계약 `src/ui/types.ts`에 있다. `UI_THEME_VARS`(CSS 변수 이름과 값)는 `shellApi.mount`가 문서 루트 요소에 지정하고, `UI_CLASSES`(공통 클래스 이름)의 모양은 `shell.css`가 정의한다. 다른 UI 항목은 자기 CSS 파일에서 `var(--pxe-…)`로 계약에 있는 이름만 쓰고 변수 값을 다시 정의하지 않으며, 공통 모양은 TS에서 `UI_CLASSES`를 붙여 얻는다. 다른 항목의 CSS 파일은 읽지도 고치지도 않는다.
- 캔버스에 직접 칠하는 색(문서 밖 배경, 체커보드)은 계약 `src/render/types.ts`의 `CANVAS_COLORS`·`CHECKER_CELL_PX`를 쓴다.
- 브라우저 기본 대화상자(`alert`·`confirm`·`prompt`)와 `beforeunload` 경고를 쓰지 않는다. 브라우저 자동화가 멈추기 때문이다.
- 텍스트·숫자 입력칸에서는 단축키가 동작하지 않는다(`keymapApi.isTextInputTarget`).
- 화면 문구는 한국어로 쓰고, 도구 이름은 `TOOL_INFO`의 라벨을 쓴다.

## 10. 테스트 규칙

- Vitest 환경은 node다. `core`·`io`·`render/viewport.ts`·`render/onion.ts`·`app/autosave.ts`는 DOM 없이 테스트한다. UI 항목은 DOM 없이 검사할 수 있는 순수 함수(항목 spec에 이름을 적었다)를 테스트하고, 화면 동작은 수용 기준의 "(브라우저)" 문장으로 통합 검증·UX 검토에서 확인한다.
- UI 파일을 테스트에서 import해도 되도록, 모듈 최상위에서 `document`·`window`에 접근하지 않는다(팩토리 함수 안에서만 접근한다). CSS import는 Vitest에서 빈 모듈로 처리된다.
- 화소 결과는 ASCII 격자 고정 자료로 적는다(`algorithms.md` 17절). 기대값을 구현과 같은 계산으로 만들지 않는다.
- 도구 테스트(W2)는 같은 웨이브의 저장소 구현을 쓸 수 없으므로, `historyApi.create(doc)`, 받은 액션을 배열에 기록하는 `dispatch`, 계약의 `DEFAULT_TOOL_OPTIONS`·`DEFAULT_VIEW`·`DEFAULT_ONION`·`DEFAULT_PREVIEW`·`DEFAULT_EFFECTS`·`DEFAULT_PRIMARY`·`DEFAULT_SECONDARY`로 채운 `EditorState`를 돌려주는 `getState`로 `ToolContext`를 만든다. 이 문맥은 테스트 파일 안에 둔다.
- 테스트는 앞 웨이브의 실제 구현만 쓴다. W3 항목은 `documentApi`·`storeApi`·`commandsApi`까지 쓸 수 있고, `actionsApi`(W3 `core-actions`)는 같은 웨이브라 쓰지 않는다. W3 UI 항목은 순수 함수를 검사하고, dispatch가 필요하면 받은 액션을 기록하는 가짜를 쓴다. W4 이후 항목은 `actionsApi`도 쓴다. 파일 선택·내려받기·저장소·대화상자처럼 브라우저 입출력만 가짜로 바꾼다.

## 11. 결정 기록

| ID | 결정 | 이유 | 버린 대안 |
| --- | --- | --- | --- |
| D1 | 문서 타입 이름을 `PixelDocument`로 한다 | 용어표(개정판)의 코드 이름이 `PixelDocument`다. `Document`는 DOM 전역 타입과 이름이 같아 UI 파일에서 가져오면 DOM 타입을 가린다 | `Document` 그대로 쓰기 |
| D2 | 구현 파일마다 계약 인터페이스 타입의 상수 하나(`xxxApi`)를 내보낸다 | 함수를 빠뜨리거나 시그니처가 다르면 생산자 항목의 타입 검사에서 바로 드러난다. 개별 함수 export는 소비자가 import할 때(다음 웨이브)에야 드러난다 | 함수 타입 별칭 + 개별 export |
| D3 | 문서는 가변 객체이고, 구조 변경은 `Command`, 화소 변경은 `Transaction`이 맡는다 | 셀 버퍼를 통째로 복사하는 불변 갱신보다 메모리와 코드가 적다. 획 진행 중 실제 셀을 고치므로 렌더러가 획 미리보기 층을 따로 알 필요가 없다 | 불변 문서 + 스냅샷 히스토리, 별도 미리보기 버퍼 |
| D4 | 셀을 `Layer.cels: Map<FrameId, PixelBuffer>`에 조밀하게 둔다 | 셀 키 문자열 형식을 여러 모듈이 맞출 필요가 없고, 빈 셀 처리 분기가 사라진다. 64×64 문서 10레이어 50프레임이 약 8MB다 | `Map<'layer:frame', buffer>` 희소 저장 |
| D5 | 줌과 팬을 장치 화소 단위 정수로 둔다 | `devicePixelRatio`가 정수가 아닌 화면에서도 모든 화소 크기가 같다 | CSS 화소 단위 줌 |
| D6 | 단축키를 `KeyboardEvent.code`로 맞추고 `key`는 읽지 않는다 | 한글 입력 상태에서 `key`는 'ㅠ' 같은 한글 자모가 되고, macOS Option 조합에서는 '˜' 같은 문자가 된다. 사용자가 한국어 사용자다 | `key` 기준, `key`와 `code` 함께 비교 |
| D7 | 선택 영역 위치는 히스토리에 넣지 않는다 | 화소 패치 명령 하나로 모든 화소 변경을 처리할 수 있다. 결과는 명세 9절에 알린다 | 선택 영역 포함 명령 |
| D8 | 색 교체를 MVP에 넣고 외곽선과 같은 항목에 둔다 | 참고 시나리오 8단계가 쓰고, 알고리즘이 작다 | '다음' 단계로 미룸 |
| D9 | 자동 저장은 localStorage + 모달이 아닌 복원 배너로 한다 | UX 점검 U6. `beforeunload`와 모달은 브라우저 자동화를 멈춘다 | 새로 고침 경고 |
| D10 | 미리보기 재생은 미리보기 패널 안에서만 한다 | 편집 중인 activeFrame이 재생 때문에 바뀌면 그리던 프레임을 잃는다 | 편집 캔버스에서 재생 |
| D11 | 스포이트는 합성 결과에서 읽는다 | 외곽선·몸을 다른 레이어에 그려도 바로 색을 집을 수 있다 | 현재 셀에서만 읽기 |
| D12 | `gifenc`를 설치하지 않았다 | GIF 내보내기가 '다음' 단계다. 개정 모드에서 기능을 넣을 때 설계자가 설치한다 | 미리 설치 |
| D13 | TypeScript 7.0.2, Vite 8.3.4, Vitest 5.0.4(설치 시점 최신), @types/node 22.20.5, fast-png 8.0.0을 쓴다. 버전 범위는 `^`로 두고 고정하지 않는다 | 하네스 스크립트가 쓰는 tsc 오류 출력 형식(editor-design 9절 형식 확인, 개정 2에서 다시 통과)과 Vitest CSS import 동작을 직접 확인했다 | 이전 메이저 버전 고정 |
| D14 | 계약 파일을 모듈별 7개로 나눈다 | 파일 하나에 모으면 600줄을 넘어 구현 담당이 필요한 부분을 찾기 어렵다. 의존 방향은 core ← tools·render·io ← ui ← app·debug로 한 방향이다 | `src/core/types.ts` 하나 |
| D15 | W1의 알고리즘 항목은 서로의 파일을 쓰지 않고, 히스토리는 버퍼 연산과 같은 항목(`core-foundation`)에 둔다 | 같은 웨이브 항목은 의존할 수 없다. 히스토리는 crop·paste·diffRect가 필요해 버퍼 항목과 묶었다 | 버퍼를 별도 웨이브로 먼저 만들기(웨이브 6개가 된다) |
| D16 | `effects.ts`는 계약 밖 내부 모듈로 둔다 | `actions.ts`만 쓰고 다른 모듈과 경계가 없다 | 계약에 EffectsApi 추가 |
| D17 | FileAction을 CoreAction과 나누고 디스패처가 보낸다 | core는 DOM·파일 API를 쓰지 않는다. 버튼·단축키·디버그 훅은 같은 `Dispatch` 하나만 안다 | core 액션이 콜백으로 파일 처리 |
| D18 | 어니언 스킨은 처음·끝을 넘어 돌지 않는다 | 알고리즘 기준서에 반복 규칙이 없고, 넘어 돌면 첫 프레임 편집 때 마지막 프레임이 겹쳐 혼란스럽다 | 반복 재생처럼 넘어 돌기 |
| D19 | 디버그 훅은 개발 모드에서만 동적 import로 설치한다 | 배포 빌드에 훅 코드가 들어가지 않는다(app-main 수용 기준으로 확인) | 항상 설치 |
| D20 | 기본 팔레트를 참고 화풍 측정 색 15개로 한다 | 사용자가 보여 준 화풍으로 바로 그릴 수 있다. 중복 추가는 막으므로 시나리오 2단계(8색 등록)는 이미 있는 색이라는 안내와 함께 통과한다 | 범용 팔레트(PICO-8 등) |
| D21 | (개정 2) 공통 CSS 변수 이름·값과 공통 클래스 이름을 계약 `src/ui/types.ts`의 `UI_THEME_VARS`·`UI_CLASSES`로 옮긴다. `shellApi.mount`가 변수를 문서 루트에 지정하고, `shell.css`는 변수 값을 다시 정의하지 않고 클래스 모양만 정의한다 | 개정 전에는 W3 UI 항목 네 개가 같은 웨이브 `ui-shell`이 만드는 `shell.css`를 읽게 되어 있었다(계획 검사 오류 4건). 같은 웨이브 항목은 동시에 만들어지므로 그 파일을 읽을 수 없고, 각자 짐작한 이름이 어긋나도 아무도 잡지 못한다. 이름을 계약 상수로 두면 TS 쪽 클래스 이름은 타입 검사가 확인하고, CSS 쪽 변수 이름은 항목마다 "계약 키만 쓴다"는 파일 검색 수용 기준으로 확인한다. 값이 계약 한 곳에만 있어 두 벌 정의가 어긋날 일도 없다 | 공통 스타일 항목(`ui-theme`, `theme.css` 하나)을 W2로 앞당기기: W1·W2가 이미 6개 항목이라 7개가 되어 동시 실행 상한을 넘고, CSS 파일만 있는 항목은 타입 검사로 이름을 확인할 수 없다. `ui-shell` 전체를 W2로 옮기기: `ui-shell`은 같은 W2의 `core-commands-store`를 써야 해서 옮길 수 없다 |
| D22 | (개정 2) 편집 캔버스·미리보기의 바깥 배경·체커보드 색을 계약 `src/render/types.ts`의 `CANVAS_COLORS`·`CHECKER_CELL_PX`로 둔다. 렌더러는 CSS 변수를 읽지 않는다 | 개정 전 렌더러 spec은 W3 `shell.css`가 정의하는 `--pxe-canvas-bg`를 W2에서 읽게 되어 있었다. D21과 같은 원인(앞 웨이브가 뒤 웨이브 파일의 이름에 기댐)이라 함께 고쳤다. `UI_THEME_VARS`의 `--pxe-canvas-bg`·`--pxe-checker-a·b`도 이 상수를 가져다 써서 값이 한 곳에만 있다 | 렌더러가 getComputedStyle로 CSS 변수 읽기 |
| D23 | (개정 2) 자동화용 data 속성 이름(`UI_DATA_ATTRS`)과 캔버스 요소 id(`UI_ELEMENT_IDS`)를 계약 상수로 둔다. `data-frame`은 0부터 센 인덱스다 | 여러 패널·조립 코드·QA·UX 자동화가 같은 문자열을 맞춰야 한다(editor-design 5절). UX 점검 P1은 캔버스 요소를 찾아 설정을 읽어야 한다 | 문서로만 적기 |
| D24 | (개정 2) 디버그 훅 획 함수를 `stroke(tool, points, opts?)`로 바꾸고, `run`은 `DEBUG_RUN_BLOCKED_TYPES`(파일 선택 창·응답 대기 대화상자·내려받기를 여는 파일 액션)를 실행하지 않는다. 저장·불러오기·내보내기는 데이터 전용 함수(`saveProject`·`loadProject`·`exportPng`·`exportSheet`·`savePalette`·`loadPalette`)로만 한다. `summary()`에 `hover`를 더한다 | editor-design 6절(개정)이 `stroke(tool, points)`와 파일 입출력 전용 함수를 요구한다. 대화상자를 여는 액션을 `run`으로 실행하면 Promise가 사용자 응답을 기다리며 끝나지 않아 자동화가 멈춘다. `hover`는 UX 점검 P4(커서 미리보기가 가리킨 칸과 칠해진 칸 비교)에 필요하다. 전용 함수는 같은 W4의 `file-actions.ts`를 쓸 수 없으므로 io 구현을 직접 부른다 | 도구를 opts에 두는 기존 시그니처, `run`에서 파일 액션 허용 |
| D25 | (개정 2) Alt 스포이트 전환을 순수 함수 `CanvasInputApi.pointerTool`로 계약에 두고, Alt만 누른 경우(Ctrl·Cmd·Shift 없음)에만 스포이트로 바꾼다 | `pixel-art-domain` 4절(개정): Alt와 다른 키를 함께 누른 조합 단축키가 있으면 조합 쪽이 우선이다. 순수 함수로 두면 브라우저 없이 Node 테스트로 판정할 수 있다 | canvas-input 안의 조건문(브라우저에서만 확인 가능) |
| D26 | (개정 2) 용어표에 맞춰 셀 별칭 `Cel`을 두고, 시트 타입 이름을 `SpriteSheet`·`SpriteSheetOptions`·`SpriteSheetLayout`·`SpriteSheetLayoutResult`로 바꾼다. Aseprite JSON 형식을 나타내는 `AsepriteSheetJson`·`SheetFrameJson` 등은 외부 형식 이름이라 그대로 둔다 | 용어표가 같은 대상을 문서·코드·UI에서 같은 이름으로 부르게 한다. 구현 전이라 지금 바꾸는 비용이 가장 작다 | 이름 유지(QA가 minor로 지적할 수 있다) |
| D27 | (개정 2) `tsconfig.json`의 `include`를 `["src"]`만으로 한다(`vite.config.ts` 제외) | editor-design 3절(개정)이 `include`를 `src`만으로 정했다. `vite.config.ts`는 Vite가 직접 읽으므로 타입 검사 대상이 아니어도 실행에 문제가 없다 | `vite.config.ts` 포함 |
| D28 | (개정 2) 구현 전 개정이라 `plan_revision`을 2로 올리되 새 웨이브를 만들지 않고 기존 항목 정의를 직접 고친다. 또 모든 항목의 `reads`·`depends_on`을 다시 맞춰, 테스트나 구현이 가져다 쓰는 앞 웨이브 파일의 생산 항목을 `depends_on`에 넣는다 | `_workspace/02_build_status.json`이 없어 대조할 빌드 기록이 없다(오케스트레이터 지시). 새 웨이브로 덧붙이면 같은 항목이 두 번 구현된다. `depends_on`이 빠지면 의존 항목이 실패해도 워크플로가 이 항목을 건너뛰지 못한다(editor-design 7절 7번) | 개정 모드 기본 절차(`R2-W1` 웨이브 추가) |
| D29 | (개정 3) 빌드 기록이 있으므로 통과 항목 16개의 정의는 그대로 두고, 수정 항목 6개를 새 웨이브에 더했다. 미완료 항목 6개(core-raster, tools-paint, tools-shape-select, app-file-actions, debug-hook, app-main)는 정의를 고쳐 R3-W1~R3-W3으로 옮기고, W5(app-main)는 웨이브째 계획 맨 뒤로 옮겼다. 배열 순서: W1, W2, W3, W4, R3-W1, R3-W2, R3-W3, W5 | editor-design 8절(개정): 웨이브 배열 순서가 실행 순서다. 계약 변경(`markDirty`, `createPixelPerfect` 인자)으로 `store.ts`·`raster.test.ts`에 타입 오류가 생기고, 웨이브 게이트가 실패하면 워크플로가 이후 웨이브를 모두 건너뛴다(`pixel-editor-build.js`의 stoppedAt). 그래서 다음 실행의 첫 웨이브(R3-W1)에 그 오류를 고치는 두 항목(core-raster, fix-store-mark-dirty)을 넣었다. 빈 웨이브는 검사기 오류라 W5는 비우지 않고 통째로 옮겼다 | core-raster를 W1에 그대로 두기: 다음 실행의 첫 게이트(W1)가 store.ts 오류로 실패해 모든 웨이브가 멈춘다. 계약을 바꾸지 않기: 결함을 고칠 수 없다 |
| D30 | (개정 3) `RasterApi.createPixelPerfect(mirrorAxis2)`로 바꾸고, 필터가 b를 뺄 때 남은 점에 b나 대칭 점이 있으면 remove를 알리지 않는다(변경안 A) | 대칭 restore가 b와 대칭 점을 함께 되돌려, 대칭 점이 획에 남아 있으면 화소가 빠졌다(8×4, 축 7, (3,0)→(4,0)→(4,1)). 시제품이 무작위 획 12000개에서 불일치 0건이었다. "획 결과 = 남은 점을 한 번에 칠한 결과" 조건을 raster.ts 한 곳에서 테스트한다 | 변경안 B(펜이 restore 뒤 대칭 점을 다시 plot): 펜·지우개에 보정 코드가 나뉜다 |
| D31 | (개정 3) `EditorStore.markDirty()`를 더했다. 자동 저장 복원 뒤 file-actions가 부른다 | 복원 문서가 저장된 상태로 보여 새 문서·열기가 확인 없이 진행되고 복원한 작업이 사라졌다(검증 P1). store.ts 한 곳만 고치면 된다 | `replaceDocument(doc, {dirty})`: `document.replace` 액션과 actions.ts까지 고쳐야 한다. 빈 명령을 히스토리에 넣기: 아무것도 바뀌지 않는 실행 취소 단계가 생긴다 |
| D32 | (개정 3) 이전 자동 저장 기록이 있으면 복원 배너를 닫은 뒤(`hideBanner`) 자동 저장을 시작하고, 배너 문구로 알린다 | 배너를 둔 채 편집하면 1초 뒤 옛 기록이 덮여 [복원]이 옛 작업을 돌려주지 못했다(검증 P11) | 기록 키 두 개(옛 기록 보관용, 새 작업용): MVP 범위를 넘는다 |
| D33 | (개정 3) `OutlineResult.clipped`는 clip과 관계없이 캔버스 밖 위치 가운데 판정용 불투명 화소의 이웃을 센다 | 선택 영역은 늘 문서 안으로 잘리므로, clip 밖을 세지 않는 옛 규칙에서는 선택 영역(전체 선택 포함)이 있으면 잘림 경고가 나오지 않았다. 판정에서 clip 밖은 이미 투명이라 clip 안 화소의 이웃만 세어진다 | actions.ts에서 전체 선택이면 clip을 null로 넘기기: 부분 선택이 가장자리에 닿은 경우를 놓친다 |
| D34 | (개정 3) 파일 이름 줄기 규칙을 계약 `FileNameApi`와 새 파일 `src/io/filename.ts`로 두고, 내보내기·프로젝트·팔레트 파일 이름과 시트 JSON 이름이 모두 이 함수를 쓴다 | 브라우저가 내려받을 때 `/`·`:` 등을 바꿔 `meta.image`와 실제 PNG 이름이 달라졌다. 이름 규칙이 export.ts·project.ts·file-actions.ts 세 곳에 따로 있었다. 새 파일·새 인터페이스라 통과한 코드에 타입 오류를 만들지 않는다 | `ExportApi`에 메서드 추가: 통과한 export.ts가 바로 타입 오류가 나고 project.ts가 export.ts에 기대게 된다. 문서 이름 입력 자체를 제한: 불러온 파일의 이름에는 적용되지 않고 사용자가 보는 이름을 바꾼다 |
| D35 | (개정 3) 미리보기 캔버스 크기는 문서 × scale 그대로 두고, CSS 크기만 캔버스 크기 × max(1, round(dpr)) ÷ dpr로 정한다 | dpr 1.25·1.5에서 브라우저가 소수 배율로 다시 확대했다. 캔버스 화소 하나가 정수 개 장치 화소로 그려진다. 캔버스 크기가 그대로라 통과 항목 수용 기준(64×64)과 맞는다 | 캔버스 버퍼를 dpr에 맞춰 키우기: 통과 항목 수용 기준·테스트와 어긋난다. 배율을 장치 화소 기준으로 다시 정의하기: dpr 2 화면에서 미리보기가 절반 크기가 된다 |
| D36 | (개정 3) 시트 JSON 프레임 filename은 Aseprite 기본 형식 `{줄기} {i}.png`로 두고, 대화상자의 Phaser 안내를 `generateFrameNames` 방식으로 바꾼다 | MVP에는 태그가 없어 `createFromAseprite`가 애니메이션을 만들지 않는다. 숫자만 쓰는 이름(`'0'`)은 시트 여러 장을 함께 불러올 때 프레임 이름이 겹칠 수 있다. 태그 기능(다음 단계) 때 다시 정한다 | filename을 `{frame}`으로 바꾸기 |
| D37 | (개정 3) UI 수정 항목(fix-preview-dpr, fix-panel-focus, fix-dialogs-enter-phaser)은 R3-W2에 두고, app-main은 이 세 항목에 depends_on을 걸지 않았다(fix-store-mark-dirty에는 건다) | 세 항목의 테스트가 store.ts를 import하므로 store.ts를 고치는 R3-W1과 같은 웨이브에 둘 수 없다. 세 항목이 실패해도 앱 조립과 통합 검증은 진행할 수 있고, 실패 항목은 다음 실행에서 다시 시도한다. 웨이브 순서상 세 항목은 app-main보다 먼저 실행된다 | 모든 수정 항목을 app-main의 depends_on에 넣기: UI 수정 하나가 실패하면 앱 조립까지 건너뛴다 |
| D38 | (개정 4) `CanvasMetrics` 필드는 그대로 두고 뜻을 "브라우저가 캔버스를 그리는 장치 화소 상자(클라이언트 좌표)"로 바꾼다. `left·top = E(가장자리)/dpr`, `cssWidth·cssHeight = (E(끝) − E(시작))/dpr`. 구하는 순수 함수 `canvasMetricsFor`는 renderer.ts에 두고 계약에는 넣지 않는다 | N5의 원인은 metrics가 브라우저 배치와 다른 기준(rect 값)을 쓴 것이다. 필드가 그대로라 소비자 3곳(canvas-input.ts, hook.ts, main.ts)과 통과 항목 테스트 5개(viewport·onion·input·hook·app)를 고치지 않아도 되고 타입 오류가 생기지 않는다. cssWidth를 그리는 상자 크기로 두면 syncSize 뒤에는 비율이 dpr과 같고, 버퍼를 맞추기 전에도 브라우저의 확대 비율을 따라간다. canvasMetricsFor는 renderer.ts와 그 테스트만 쓴다 | `CanvasMetrics`에 `dpr`·`deviceLeft`·`deviceTop` 필드 추가: 객체 리터럴을 만드는 통과 항목 테스트 5개와 QA 확인용 테스트 3개가 타입 오류가 나서 수정 항목이 4개로 는다. `cssWidth = canvas.width/dpr`(QA 제안): syncSize 뒤에는 결과가 같지만 버퍼를 맞추기 전에는 확대 비율을 놓친다 |
| D39 | (개정 4) 포인터 장치 좌표를 1/64 장치 화소 격자(`LAYOUT_UNITS_PER_DEVICE_PX`)에 맞춘 뒤 floor한다. 이 값을 계약 상수로 두고 renderer.ts(가장자리 반올림)와 viewport.ts(포인터)가 같이 쓴다 | D38만으로는 배율 1.25·1.75의 열에서 Chrome이 넘기는 float32 포인터 좌표(406.4 → 406.39999)가 정수 장치 위치를 357.99999로 만들어 앞 열이 고른다(설계 시제품 변이 검사에서 8개 테스트 실패). 격자 맞춤이 지우는 차이는 1/128 장치 화소 미만이라 실제 포인터 위치를 옆 화소로 옮기지 않는다. 1/64는 수정 1회차가 가장자리 반올림에 쓴 값과 같다 | float 허용 오차(예: 1e-6) 더하기: 기준이 임의값이 되고 가장자리 반올림의 격자와 따로 논다 |
| D40 | (개정 4) 수정 항목 `fix-canvas-pointer-mapping` 하나에 renderer.ts와 viewport.ts를 함께 맡기고, 새 웨이브 R4-W1을 계획 맨 뒤(W5 뒤)에 둔다. 브라우저 회귀 시나리오 `_workspace/qa-probes/browser/r4-pointer-sweep.mjs`를 설계자가 만들어 수용 기준에 넣는다 | 두 파일의 변경이 함께 있어야 회귀 기준(정수 위치 불일치 0)을 만족한다. 둘을 같은 웨이브의 두 항목으로 나누면 서로의 결과 없이 테스트할 수 없다. 모든 기존 항목이 통과했고 이 수정을 기다리는 미완료 항목이 없으므로 맨 뒤에 둔다. 기존 QA 시나리오는 화면 맞춤 줌만 재서 배율 1.75·2에서 줌 16을 확인하지 못한다. 새 시나리오는 줌 16·1을 모든 배율에서 재고, 설계 때 현재 코드(6가지 모두 실패)와 시제품 사본(6가지 모두 통과)으로 판정이 갈리는 것을 확인했다 | render-canvas·render-viewport 두 항목으로 나누기, QA 시나리오만 수용 기준에 쓰기 |

## 12. 웨이브 구성

개정 4의 배열 순서(실행 순서)다. "실행"은 다음 구현 실행에서 실제로 구현되는 항목이다(통과 항목은 건너뛴다). 상태는 `_workspace/02_build_status.json` 기준이다.

| 웨이브 | 항목 수 | 항목 | 상태 |
| --- | --- | --- | --- |
| W1 core 기초와 화소 알고리즘 | 5 | core-foundation, core-document, core-fill-outline, io-png, render-viewport | 모두 통과(core-raster는 R3-W1로 옮김) |
| W2 상태 저장소·입출력·렌더러 | 4 | core-commands-store, io-export, io-project-palette, render-canvas | 모두 통과(도구 두 항목은 R3-W2로 옮김) |
| W3 액션 처리와 UI 패널 | 6 | core-actions, ui-shell, ui-color-palette, ui-layers-timeline, ui-dialogs, ui-preview-effects | 모두 통과 |
| W4 입력 | 1 | ui-input | 통과(app-file-actions는 R3-W2, debug-hook은 R3-W3으로 옮김) |
| R3-W1 계약 대기 항목 재실행과 core·io 수정 | 4 | core-raster, fix-store-mark-dirty, fix-outline-clipped, fix-io-filenames | 모두 통과 |
| R3-W2 도구·파일 액션·UI 수정 | 6 | tools-paint, tools-shape-select, app-file-actions, fix-preview-dpr, fix-panel-focus, fix-dialogs-enter-phaser | 모두 통과 |
| R3-W3 디버그 훅 | 1 | debug-hook | 통과 |
| W5 앱 조립 | 1 | app-main | 통과 |
| R4-W1 편집 캔버스 포인터 좌표 수정(N5·N6) | 1 | fix-canvas-pointer-mapping | 실행. render-viewport(W1)·render-canvas(W2)의 파일을 고친다 |

(브라우저) 수용 기준은 W5가 끝나야 확인할 수 있다. 항목 검증 단계에서는 코드 경로를 `파일:줄`로 확인하고, 3단계 통합 검증·UX 검토에서 다시 확인한다.

개정 3 직후 `npm run typecheck`는 오류 7건으로 실패한다: `src/core/raster.test.ts` 6건(TS2554, core-raster가 고친다), `src/core/store.ts` 1건(TS2741, fix-store-mark-dirty가 고친다). 두 항목 모두 R3-W1에 있어 R3-W1 게이트에서 해소된다. `npm test`와 `npm run build`는 통과한다.

개정 4 직후 `npm run typecheck`는 오류 0건으로 통과한다. 계약 `src/render/types.ts`에 상수 `LAYOUT_UNITS_PER_DEVICE_PX` 하나를 더하고 주석만 고쳤기 때문이다. R4-W1은 다음 실행의 첫 웨이브이자 유일한 실행 웨이브다.
