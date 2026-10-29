# 픽셀 에디터 아키텍처

- 작성: editor-architect, 2026-10-13
- 계획 개정: 6 (`_workspace/01_architect_plan.json`, 웨이브 16개·항목 56개, 2026-10-28 개정. 개정 5는 Claude Code용 MCP 서버를 더했다(13절). 개정 6은 실시간 탭 공동 편집 결함(N7·N8·N9·B42)을 고쳤다(8-2절, 13-6절))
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
| tsconfig | 파일 하나, 프로젝트 참조 없음, `noEmit: true`, `include: ["src"]`, `types: ["vite/client", "node"]` | `_workspace`(QA 확인용 테스트)와 `vite.config.ts`는 타입 검사 대상이 아니다. QA 확인용 테스트의 타입 오류가 웨이브 게이트를 막지 않게 하기 위해서다. `node` 타입은 테스트가 `Buffer`·`node:zlib`를 쓰기 위해 넣었고, 테스트가 아닌 `src` 코드는 Node API를 쓰지 않는다(개정 5 예외: Node에서만 실행되는 `src/mcp/`와 `vite.config.ts`가 부르는 `src/mcp/dev-status.ts`) |
| MCP SDK(개정 5) | @modelcontextprotocol/sdk 1.32.2 | `McpServer.registerTool`, `StdioServerTransport`, 테스트용 `InMemoryTransport`·`Client`. 확인한 API는 `.claude/skills/pixel-mcp/references/sdk-notes.md`와 같다 |
| 스키마(개정 5) | zod 4.6.7 | 도구 입력 스키마. SDK가 `^3.25 \|\| ^4`를 받는다 |
| WebSocket(개정 5) | ws 8.22.0, @types/ws 8.18.2 | 브리지 서버(Node). 브라우저 쪽은 내장 `WebSocket`을 쓴다 |
| TS 실행기(개정 5) | tsx 4.23.15 | `.mcp.json`과 `npm run mcp`가 `node --import tsx src/mcp/server.ts`(환경 변수 `TSX_DISABLE_CACHE=1`)로 빌드 없이 실행한다(D57). 헤드리스 엔진이 쓰는 모듈(core·tools·io·debug/hook.ts)이 Vite 없이 Node에서 불러와지는 것을 설계 때 확인했다(`_workspace/tmp/r5/probe-node.ts`, 0.6초) |

`package.json` 스크립트: `dev`(vite), `build`(vite build), `typecheck`(tsc --noEmit -p tsconfig.json), `test`(vitest run src/), `mcp`(TSX_DISABLE_CACHE=1 node --import tsx src/mcp/server.ts, 개정 5). 구현 담당은 패키지를 설치하지 않는다. 필요한 패키지가 생기면 계약 변경 요청으로 보고한다. 프로젝트 루트 `.mcp.json`은 서버 이름 `pixel-editor`, 명령 `node --import tsx src/mcp/server.ts`, 환경 변수 `TSX_DISABLE_CACHE=1`로 Claude Code에 등록한다(설계자가 만들었다. D57).

## 2. 디렉터리와 파일

괄호 안은 그 파일을 만드는 계획 항목이다. `계약`은 설계자만 고치는 파일이다.

```text
index.html                  (스캐폴드, app-main이 고친다)
vite.config.ts              (스캐폴드, 개정 5 app-main-mcp-bridge가 브리지 상태 플러그인을 더한다)
tsconfig.json               (스캐폴드)
.mcp.json                   (개정 5 설계자) Claude Code 프로젝트 범위 MCP 등록. 서버 이름 pixel-editor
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
├── debug/
│   ├── types.ts            계약: PxeDebugApi·DebugDeps·DEBUG_RUN_BLOCKED_TYPES, (개정 5) 화소 격자·미리보기 이미지 형식, 브리지 상수·메시지
│   ├── hook.ts             debugApi (debug-hook, 개정 5 debug-hook-mcp)
│   ├── pixel-map.ts        화소 격자 그리기·읽기(내부 모듈, hook.ts만 사용) (개정 5 debug-hook-mcp)
│   ├── preview-image.ts    미리보기 PNG 만들기(내부 모듈, hook.ts만 사용) (개정 5 debug-hook-mcp)
│   └── bridge-client.ts    bridgeClientApi: 브라우저 탭 ↔ MCP 서버 WebSocket, 연결 표시 (개정 5 debug-bridge-client)
└── mcp/                    (개정 5) Node에서만 실행. ui·render/renderer·main.ts·app/browser-files.ts를 import하지 않는다
    ├── types.ts            계약: 도구 이름·묶음·커버리지 표, EditorTarget, 브리지 서버·라우터·파일·도구 묶음·서버 조립 API, 안내문
    ├── files.ts            mcpFilesApi: 프로젝트 폴더 안으로 제한한 파일 읽기·쓰기 (mcp-files)
    ├── bridge-server.ts    bridgeServerApi: 127.0.0.1 HTTP·WebSocket 브리지 (mcp-bridge-server)
    ├── tool-kit.ts         toolKit: 입력 스키마 조각, 결과·오류 문구 도우미 (mcp-tool-kit)
    ├── headless.ts         headlessTargetApi: Node 에디터 엔진 (mcp-headless)
    ├── router.ts           targetRouterApi: auto·headless·live 대상 고르기 (mcp-router)
    ├── dev-status.ts       devStatusApi: Vite 개발 서버의 브리지 상태 경로 플러그인 (app-main-mcp-bridge)
    ├── tools-doc.ts        docTools: 상태·대상·문서·실행 취소·알림·자동 저장 도구 8개 (tools-doc)
    ├── tools-draw.ts       drawTools: 그리기·선택·효과·색·도구 옵션 도구 7개 (tools-draw)
    ├── tools-struct.ts     structTools: 레이어·프레임·팔레트·보기·어니언 스킨·미리보기 도구 6개 (tools-struct)
    ├── tools-read.ts       readTools: 화소 격자 읽기·화소 읽기·셀 통계·미리보기 이미지 도구 4개 (tools-read)
    ├── tools-file.ts       fileTools: 프로젝트·PNG·시트·팔레트 파일 도구 6개 (tools-file)
    ├── create-server.ts    mcpServerFactory: McpServer 조립 (mcp-server)
    ├── runtime.ts          mcpRuntime: stdio 연결·브리지·종료 처리 (mcp-server)
    └── server.ts           진입점(console 출력을 stderr로 돌린 뒤 runtime을 동적 import) (mcp-server)
```

테스트 파일은 각 항목의 `tests`에 적힌 이름으로 같은 폴더에 둔다.

## 3. 데이터 모델

정확한 정의는 `src/core/types.ts`다.

- `RGBA`: premultiply하지 않은 0\~255 정수 네 개. 색 비교는 네 값 완전 일치
- `HexColor`: 소문자 `#rrggbb`(알파 255) 또는 `#rrggbbaa`. 파일·UI·디버그 훅에서 쓰는 문자열 형식
- `PixelBuffer`: `{width, height, data: Uint8ClampedArray}`, 행 우선 RGBA
- `Cel`: 셀 화소 데이터. `PixelBuffer`와 같은 형식의 별칭이다. 합성 결과처럼 셀이 아닌 버퍼는 `PixelBuffer`로 부른다
- `PixelDocument`: `name`, `width`·`height`(문서를 만든 뒤 바뀌지 않음), `palette: RGBA[]`, `layers: Layer[]`(0번이 맨 아래), `frames: Frame[]`(배열 순서가 재생 순서), `tags: Tag[]`(MVP에서는 빈 배열)
- `Layer`: `id`('l1' 형식), `name`, `visible`, `opacity`(0\~1), `cels: Map<FrameId, Cel>`
- `Frame`: `id`('f1' 형식), `duration`(ms 정수, 10\~65535)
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

계약 파일 8개: `src/core/types.ts`, `src/tools/types.ts`, `src/render/types.ts`, `src/io/types.ts`, `src/ui/types.ts`, `src/app/types.ts`, `src/debug/types.ts`, `src/mcp/types.ts`(개정 5). 타입·인터페이스·상수만 있고, 어떤 항목의 `owns`에도 들어가지 않는다.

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
| src/debug/hook.ts | `debugApi` | `DebugApi` | debug-hook(개정 5 debug-hook-mcp가 버전 2로 고친다) |
| src/debug/bridge-client.ts | `bridgeClientApi` | `BridgeClientApi` | debug-bridge-client(개정 5) |
| src/mcp/files.ts | `mcpFilesApi` | `McpFilesApi` | mcp-files(개정 5) |
| src/mcp/bridge-server.ts | `bridgeServerApi` | `BridgeServerApi` | mcp-bridge-server(개정 5) |
| src/mcp/tool-kit.ts | `toolKit` | `McpToolKit` | mcp-tool-kit(개정 5) |
| src/mcp/headless.ts | `headlessTargetApi` | `HeadlessTargetApi` | mcp-headless(개정 5) |
| src/mcp/router.ts | `targetRouterApi` | `TargetRouterApi` | mcp-router(개정 5) |
| src/mcp/dev-status.ts | `devStatusApi` | `DevStatusApi` | app-main-mcp-bridge(개정 5) |
| src/mcp/tools-doc.ts | `docTools` | `McpToolGroup` | tools-doc(개정 5) |
| src/mcp/tools-draw.ts | `drawTools` | `McpToolGroup` | tools-draw(개정 5) |
| src/mcp/tools-struct.ts | `structTools` | `McpToolGroup` | tools-struct(개정 5) |
| src/mcp/tools-read.ts | `readTools` | `McpToolGroup` | tools-read(개정 5) |
| src/mcp/tools-file.ts | `fileTools` | `McpToolGroup` | tools-file(개정 5) |
| src/mcp/create-server.ts | `mcpServerFactory` | `McpServerFactoryApi` | mcp-server(개정 5) |
| src/mcp/runtime.ts | `mcpRuntime` | `McpRuntimeApi` | mcp-server(개정 5) |

예: `export const colorApi: ColorApi = { parseHex, toHex, equals };`

같은 웨이브 항목끼리는 서로의 파일을 가져다 쓰지 않는다(`import`도, `reads`도 하지 않는다). 동시에 만들어지는 중이라 읽을 수 없기 때문이다.

- W1 알고리즘 항목(`core-document`, `core-raster`, `core-fill-outline`)은 `buffer.ts`를 쓰지 않고 인덱스 계산 `(y*width+x)*4`로 버퍼를 직접 읽고 쓴다.
- CSS도 같다. `ui-shell`을 뺀 W3 UI 항목 네 개(`ui-color-palette`, `ui-layers-timeline`, `ui-dialogs`, `ui-preview-effects`)는 같은 웨이브 `ui-shell`의 `shell.css`를 읽지 않는다. 공통 CSS 변수·클래스 이름은 계약 `src/ui/types.ts`의 `UI_THEME_VARS`·`UI_CLASSES`만 보고 쓰고, `ui-shell`이 그 이름 그대로 변수를 지정하고 클래스 모양을 정의한다(D21).
- W2 렌더러(`render-canvas`)는 W3가 만드는 CSS 변수를 읽지 않고 계약 `src/render/types.ts`의 `CANVAS_COLORS`를 쓴다(D22).
- W2 도구 항목은 같은 웨이브 저장소(`store.ts`)를, W3 UI 항목은 같은 웨이브 액션 처리기(`actions.ts`)를, W4 디버그 훅은 같은 웨이브 파일 액션(`file-actions.ts`)을 쓰지 않는다.
- (개정 3) R3-W1의 네 항목(raster.ts, store.ts, outline.ts, io 파일 이름)은 서로의 파일을 쓰지 않는다. store.ts를 테스트에서 import하는 UI 수정 항목은 그래서 R3-W2에 두었다. R3-W2의 도구 항목은 저장소·액션 구현을 쓰지 않고, debug-hook은 도구 파일이 생긴 뒤인 R3-W3에서 만든다.
- (개정 5) R5-W1의 다섯 항목은 서로의 파일을 쓰지 않는다. `debug-bridge-client`의 테스트는 같은 웨이브에서 고치는 hook.ts 대신 가짜 `PxeDebugApi` 객체를 쓰고, `mcp-bridge-server`의 테스트는 `ws` 클라이언트로 브라우저 탭을 흉내 낸다. R5-W2의 `mcp-router`는 가짜 브리지·가짜 대상으로 테스트한다(헤드리스 대상이 같은 웨이브라서). R5-W3 도구 묶음 다섯 개는 서로를 import하지 않고 각자 `McpServer`를 만들어 자기 묶음만 등록해 테스트한다. 다섯 묶음을 한 서버에 모으는 일은 R5-W4 `mcp-server`가 한다.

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
| B13 | 파일 액션 | src/app/file-actions.ts | src/app/dispatcher.ts, src/main.ts(화면용·자동화용 처리기 두 개, 개정 6) | `FileActionHandler`, `FileAction`, `FileActionDeps.interactive`, `FILE_ACTION_NEEDS_DIALOG_MESSAGE` | 대화상자 취소 시 ok false, 문서를 바꾸지 않는지. (개정 6) interactive false면 `dialogs`·`files.pickText`를 한 번도 부르지 않는지(실패는 `notice.show` error 뒤 ok false), 대화상자가 필요한 다섯 액션이 문서·알림을 바꾸지 않고 `FILE_ACTION_NEEDS_DIALOG_MESSAGE`로 끝나는지, 그 밖의 상태 변화(기록 없음 → hideBanner, 깨진 기록 → 배너 유지)가 interactive true와 같은지 |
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
| B29 | 자동 저장 | src/app/autosave.ts | src/main.ts, src/app/file-actions.ts | `AutosaveApi`, `AutosaveRecord`, `StorageLike`, `FileActionDeps.hideBanner`, `AutosaveHandle.saveNow` | live·markDirty 알림에 쓰지 않는지, 트랜잭션 진행 중에는 미루는지, 저장 예외를 삼키는지, main.ts가 이전 기록이 있으면 `hideBanner` 뒤에만 start하는지(개정 3). (개정 6) main.ts의 hideBanner가 start 뒤 dirty일 때 `saveNow`를 부르는지, saveNow가 획 도중이면 미루는지 |
| B30 | 화면 영역 | src/ui/shell.ts | src/main.ts | `ShellApi`, `ShellRegions`, `UI_REGION_IDS` | 영역 id |
| B31 | 미리보기 재생 위치 | src/ui/preview-panel.ts | src/debug/hook.ts(main.ts가 previewFrame으로 연결) | `PreviewPanel.currentFrame` | 재생 중 값이 프레임 시간대로 바뀌는지 |
| B32 | 디버그 훅 | src/debug/hook.ts | src/main.ts(설치), QA·UX 브라우저 자동화 | `DebugApi`, `PxeDebugApi`, `DebugDeps`, `DEBUG_RUN_BLOCKED_TYPES`, `HOOK_STROKE_ACTIVE_MESSAGE` | 개발 모드에서만 설치, 배포 빌드에 없음, `stroke`가 `deps.tools`의 도구 객체와 `deps.toolContext`를 거치는지(main.ts가 캔버스 입력과 같은 객체를 넘기는지), `run`이 차단 목록 액션을 dispatch하지 않는지, 파일 입출력 함수가 파일 선택 창·대화상자를 열지 않는지. (개정 6) main.ts가 `dispatch`에 화면용 디스패처가 아니라 `automationDispatch`를 넘기는지, `stroke`·`drawPixelMap`이 활성 트랜잭션이 있으면 도구·트랜잭션을 부르기 전에 거부하는지 |
| B33 | 공통 스타일 이름 | src/ui/types.ts(UI_THEME_VARS·UI_CLASSES)를 적용하는 src/ui/shell.ts(mount에서 변수 지정), src/ui/shell.css(클래스 모양) | src/ui/palette.css, src/ui/timeline.css, src/ui/dialog.css, src/ui/preview.css와 각 패널 TS(toolbar.ts, statusbar.ts, color-panel.ts, palette-panel.ts, layers-panel.ts, timeline-panel.ts, dialog.ts, new-document-dialog.ts, export-dialog.ts, preview-panel.ts, effects-panel.ts), src/main.ts(배너) | `UI_THEME_VARS`, `UI_CLASSES` | CSS 파일의 `var(--pxe-…)`가 모두 계약 키인지, 어떤 CSS 파일도 `--pxe-` 변수 값을 다시 정의하지 않는지, shell.css에 UI_CLASSES의 모든 클래스 선택자가 있는지, 변수를 `#app`이 아니라 문서 루트에 지정해 body에 붙은 대화상자에도 적용되는지 |
| B34 | 캔버스 공통 색 | src/render/types.ts(CANVAS_COLORS·CHECKER_CELL_PX) | src/render/renderer.ts, src/ui/preview-panel.ts, src/ui/types.ts(UI_THEME_VARS가 값을 가져다 씀) | `CANVAS_COLORS`, `CHECKER_CELL_PX` | 렌더러가 CSS 변수·getComputedStyle을 읽지 않는지, 편집 캔버스와 미리보기의 체커보드 색이 같은지 |
| B36 | 파일 이름 줄기(개정 3) | src/io/filename.ts | src/io/export.ts, src/io/project.ts, src/app/file-actions.ts(palette.export), src/ui/export-dialog.ts(프레임 이름 안내) | `FileNameApi`, `FILE_NAME_UNSAFE_CHARS` | 모든 파일 이름·`meta.image`·`frames[].filename`이 같은 줄기를 쓰는지, 소비자가 따로 이름을 거르지 않는지(file-actions의 옛 baseName이 지워졌는지), 문서 이름 표시는 바꾸지 않는지 |
| B37 | 미리보기 CSS 크기(개정 3) | src/core/types.ts(`PreviewSettings.scale` 주석) | src/ui/preview-panel.ts | `PreviewSettings` | canvas.width는 문서 × scale 그대로이고 CSS 크기만 × max(1, round(dpr)) ÷ dpr인지, 창 크기·배율이 바뀌면 다시 계산하는지 |
| B35 | 자동화용 속성과 요소 id | src/ui/types.ts(UI_DATA_ATTRS·UI_ELEMENT_IDS) | 패널 TS 전부, src/main.ts(편집 캔버스 id, 배너 버튼), src/ui/preview-panel.ts(미리보기 캔버스 id), QA·UX 브라우저 자동화 | `UI_DATA_ATTRS`, `UI_ELEMENT_IDS` | `data-action` 값이 실제 Action type인지, `data-frame`이 0부터 센 인덱스인지, 두 캔버스 id가 계약 값과 같은지 |
| B38 | 훅 확장: 화소 격자·미리보기 이미지(개정 5) | src/debug/hook.ts, src/debug/pixel-map.ts, src/debug/preview-image.ts | src/mcp/headless.ts(toTarget), src/debug/bridge-client.ts(실시간 호출), src/mcp/tools-draw.ts, src/mcp/tools-read.ts | `PxeDebugApi.drawPixelMap`·`readPixelMap`·`previewImage`, `PixelMapDrawInput`, `PixelMapReadResult`, `PreviewImageOptions`, `PIXEL_MAP_CHARS`, `PIXEL_MAP_MAX`, `PREVIEW_IMAGE_*`, `STRICT_HEX_PATTERN` | 격자 그리기가 트랜잭션 하나(실행 취소 한 단계)인지, 실패하면 셀·히스토리를 바꾸지 않는지, 숨긴 레이어를 거부하는지, 읽은 결과를 그대로 다시 그리면 같은 해시인지, 팔레트 색 문자가 팔레트 인덱스로 고정인지, 미리보기가 캔버스·getImageData 없이 셀 버퍼에서 정수 배율로 만들어지는지 |
| B39 | 대상 인터페이스(개정 5) | src/mcp/headless.ts(`toTarget`), src/mcp/bridge-server.ts(`target`) | src/mcp/router.ts, src/mcp/tools-*.ts | `EditorTarget`, `AsyncDebugApi`, `BridgeMethod` | 두 구현이 모든 `BridgeMethod`를 갖는지, 훅이 던진 Error와 ok=false 결과가 그대로 전달되는지(실시간은 Error 문구), 실시간 호출이 뒤쪽 undefined 인자를 잘라 보내는지 |
| B40 | 브리지 메시지(개정 5) | src/mcp/bridge-server.ts(`BridgeRequest`, 응답 대기) | src/debug/bridge-client.ts(`BridgeHello`, `BridgeResponse`) | `BridgeClientMessage`, `BridgeServerMessage`, `BRIDGE_METHODS`, `PXE_HOOK_VERSION`, `BRIDGE_REQUEST_TIMEOUT_MS`, `BRIDGE_ALLOWED_ORIGIN_PATTERN`, `BRIDGE_BUSY_WAIT_MS`, `BRIDGE_BUSY_MESSAGE` | 클라이언트가 `Object.hasOwn(BRIDGE_METHODS, method)`일 때만 실행하는지(`constructor`·`__proto__`·`pixelToClient` 거부), params 최상위 null을 undefined로 바꾸는지, 서버가 hookVersion이 다른 탭을 쓰지 않는지(개정 6: 버전 2 탭도 거부), Origin 없는 접속을 거절하는지. 서버의 메서드별 반환 타입은 실행 중 검사 없이 JSON 경계를 믿는다(계약 `EditorTarget` 주석): 훅 반환 타입을 바꿀 때 JSON으로 왕복되는지 함께 본다. (개정 6) 대기 응답(`BRIDGE_BUSY_MESSAGE`)이 서버 제한 시간 10초보다 먼저 가는지(8초) |
| B41 | 브리지 상태 경로(개정 5) | src/mcp/dev-status.ts(Vite 플러그인, `BRIDGE_HEALTH_PATH` 조회), src/mcp/bridge-server.ts(`BRIDGE_HEALTH_PATH` 응답) | src/debug/bridge-client.ts(`domStatusFetcher`), vite.config.ts | `BridgeDevStatus`, `BridgeHealth`, `BRIDGE_STATUS_PATH`, `BRIDGE_HEALTH_PATH`, `DEV_STATUS_PROBE_TIMEOUT_MS` | 상태 경로가 서버 유무와 관계없이 200 JSON인지, available이 false면 브라우저가 WebSocket을 열지 않는지(서버가 없을 때 콘솔 오류 0건), 다른 프로그램이 5199를 쓰면 available이 false인지 |
| B42 | 대상 고르기 → 도구(개정 5) | src/mcp/router.ts | src/mcp/tools-*.ts, src/mcp/create-server.ts, src/mcp/runtime.ts | `TargetRouter`, `TargetAcquired`, `TargetStatus`, `TargetSwitchResult`, `TargetSwitchOptions` | 도구 호출마다 `acquire`를 한 번 부르는지, 대상이 바뀐 첫 호출 결과에 `targetSwitched`가 붙는지, live 고정에 탭이 없으면 `npm run dev` 안내 오류인지, 헤드리스 대상을 한 번만 만드는지. (개정 6) acquire 뒤의 모든 실패가 `kit.fail(문구, acq)` 또는 `kit.afterAcquire`를 거쳐 `targetSwitched`를 싣는지(도구 파일에 acq 없이 `kit.fail`을 부르는 곳이 acquire 앞에만 있는지), 실시간 탭 번호가 바뀌어도 switched가 오는지 |
| B43 | 경로 제한(개정 5) | src/mcp/files.ts | src/mcp/tools-file.ts, src/mcp/runtime.ts | `McpFiles`, `McpFilesApi`, `MCP_ROOT_ENV` | 루트 밖(`..`, 다른 절대 경로, 심볼릭 링크)을 거부하는지, 덮어쓰기 검사가 쓰기 전에 끝나는지(시트는 PNG·JSON 두 파일 모두 검사한 뒤 쓴다), 실패한 호출이 파일을 만들지 않는지 |
| B44 | 도구 공통 도우미(개정 5) | src/mcp/tool-kit.ts | src/mcp/tools-*.ts | `McpToolKit`, `McpSchemaKit`, `McpResultBody` | 색 스키마 오류 문구에 형식 예가 있는지, 레이어·프레임·좌표 오류 문구에 있는 값 범위·목록이 있는지, 처리 함수 예외가 `isError` 결과가 되는지, 결과 텍스트와 `structuredContent`가 같은 내용인지. (개정 6) `changeInfo`의 notice가 `noticeSeq`가 바뀐 경우에만 실리는지, `fail(문구, acq)`의 결과 모양이 계약 주석과 같은지 |
| B45 | 도구 묶음 → 서버(개정 5) | src/mcp/tools-doc.ts, tools-draw.ts, tools-struct.ts, tools-read.ts, tools-file.ts | src/mcp/create-server.ts | `McpToolGroup`, `MCP_TOOL_GROUPS`, `MCP_TOOL_INFO`, `MCP_TOOL_JSON_BUDGET`, `McpToolDeps` | 묶음마다 `MCP_TOOL_GROUPS` 목록과 정확히 같은 이름을 등록하는지, 주석(annotations)이 `MCP_TOOL_INFO`대로인지, 묶음 정의 JSON 크기가 예산 안인지, 최상위 스키마에 유니언이 없는지 |
| B46 | 커버리지 표(개정 5) | src/mcp/types.ts(`MCP_ACTION_COVERAGE`, `MCP_HOOK_COVERAGE`) | src/mcp/create-server.ts(등록 확인 테스트), `.claude/skills/pixel-mcp-review/scripts/mcp-coverage.mjs` | `McpCoverage`, `McpToolName` | 표의 모든 도구 이름이 `listTools()`에 있는지, 표가 가리키는 도구가 그 액션·훅 함수를 실제로 부르는지(예: `layer.move` → `layer_edit {op:'move'}`), 표 항목이 한 줄 형식인지 |
| B47 | 브라우저 조립(개정 5) | src/debug/bridge-client.ts | src/main.ts(DEV 분기), vite.config.ts | `BridgeClientApi`, `BridgeClientDeps`, `BRIDGE_UI`, `BRIDGE_NOTICES` | `import.meta.env.DEV`에서만 동적 import로 시작하는지, 연결 표시가 상태 표시줄 패널 요소(`statusbar.el`, `.pxe-status` flex 줄)의 마지막 자식으로 붙어 한 줄 오른쪽 끝에 놓이고 연결 중에만 보이는지(개정 6에서 계약 주석을 구현 위치에 맞췄다), 배포 빌드(`dist/`)에 `__pxe_mcp`·`pxe-mcp-status` 문자열이 없는지. (개정 6) `isBusy`로 `canvasInput.isBusy()`를 넘기는지 |
| B49 | 사람 획 → 브리지 대기(개정 6) | src/ui/canvas-input.ts(`isBusy`), src/main.ts(연결) | src/debug/bridge-client.ts | `BridgeClientDeps.isBusy`·`now`, `BRIDGE_WAIT_WHILE_BUSY`, `BRIDGE_BUSY_POLL_MS`, `BRIDGE_BUSY_WAIT_MS`, `BRIDGE_BUSY_MESSAGE` | 쓰기 메서드만 기다리고 읽기 메서드는 줄 맨 앞일 때 바로 실행하는지, 받은 순서를 지키는지, 8초가 넘은 요청에 훅을 부르지 않고 답하는지, 소켓이 닫히면 줄을 답 없이 버리는지, 손을 뗀 뒤 50ms 안팎에 실행하는지(브라우저 r6-midstroke `queued`) |
| B50 | 자동화 디스패처(개정 6) | src/app/file-actions.ts(interactive false), src/main.ts(`automationDispatch`) | src/debug/hook.ts(`run`), 실시간 대상의 src/mcp/tools-doc.ts(`autosave_resolve`) | `DebugDeps.dispatch`, `FileActionDeps.interactive`, `FILE_ACTION_NEEDS_DIALOG_MESSAGE` | 훅 `run({type: 'autosave.restore'})`가 기록이 없거나 깨졌을 때 대화상자 없이 2초 안에 끝나는지, 화면 배너 버튼은 그대로 대화상자를 쓰는지(브라우저 r6-autosave `quiet`·`interactiveKept`) |
| B51 | 배너 상태(개정 6) | src/main.ts(`autosaveStatus`) | src/debug/hook.ts(`summary().autosave`) → src/mcp/tools-doc.ts(`autosave_resolve` 사전 확인), Claude(`editor_status`) | `DebugAutosave`, `DebugDeps.autosave`, `DebugSummary.autosave`, `DEBUG_AUTOSAVE_NONE` | 배너를 보일 때·숨길 때 값이 함께 바뀌는지, 헤드리스는 늘 `DEBUG_AUTOSAVE_NONE`인지, 도구가 bannerVisible false면 run을 부르지 않는지 |
| B52 | 대상 옮기기 확인(개정 6) | src/mcp/router.ts(`setMode`) | src/mcp/tools-doc.ts(`editor_target`) | `TargetSwitchOptions`, `TARGET_TRANSFER_DIRTY_MESSAGE`, `LoadProjectOptions`, `EditorTarget.summary`·`loadProject` | 옮길 곳 dirty를 모드를 바꾸기 전에 읽는지, 거부하면 모드·두 문서가 그대로인지, 옮긴 뒤 `loadProject(text, {markDirty: true})`로 저장 안 됨 표시가 남는지, `discard`가 도구 스키마에서 router까지 전달되는지 |
| B48 | stdio 진입점(개정 5) | src/mcp/server.ts, src/mcp/runtime.ts, src/mcp/create-server.ts | .mcp.json, package.json(`mcp`), Claude Code | `McpRuntimeApi`, `McpServerFactoryApi`, `MCP_SERVER_INSTRUCTIONS` | server.ts에 정적 import가 없고 console.log·info·debug를 stderr로 돌린 뒤 runtime을 불러오는지, stdin이 닫히면 브리지 포트를 닫고 끝나는지, 연결이 5초(목표 2초) 안인지 |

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

### 8-1. 개정 5: MCP 공통 기능(훅 버전 2)

MCP 서버의 두 대상(헤드리스·실시간)이 같은 코드를 쓰도록 새 기능은 훅에 넣었다. `version`은 `PXE_HOOK_VERSION`(2)이다.

| 함수·필드 | 용도 | 반환 |
| --- | --- | --- |
| `summary().effects` | 효과 패널 설정(외곽선 위치·이웃·색, 색 교체 두 색, 범위) | `DebugEffects` |
| `saveProject({markSaved: true})` | 직렬화한 뒤 `store.markSaved()`(파일에 실제로 쓴 뒤 MCP가 부른다) | `string` |
| `drawPixelMap({rows, legend, x?, y?}, at?)` | 문자 격자를 셀에 한 번에 칠한다. 트랜잭션 하나, 실패하면 아무것도 바꾸지 않는다. 범례 `null`은 건드리지 않는 칸, 투명은 `#00000000` | `{ok, message?, changed}` |
| `readPixelMap({x, y, width, height, layer, frame, source})` | 영역(최대 64×64)을 같은 형식으로 읽는다. 팔레트 i번 색은 `PIXEL_MAP_CHARS[i]`, 투명은 `.` | `{rect, rows, legend, truncatedFrom}` |
| `previewImage({frame, layer, background, grid, maxSize})` | 합성 결과(또는 한 레이어)를 정수 배율로 키운 PNG(base64). 체커보드·단색·투명 배경, 격자선, 모든 프레임 가로 잇기 | `{png, width, height, scale, frames}` |

예:

```js
__pxe.drawPixelMap({ rows: ['.KK.', 'KWWK', '.KK.'], legend: { K: '#080808', W: '#f8f8f8', '.': null }, x: 10, y: 4 })
__pxe.readPixelMap({ x: 8, y: 2, width: 8, height: 6 })   // { rect, rows: ['AA..', …], legend: { A: '#080808', '.': '#00000000' }, truncatedFrom: null }
__pxe.previewImage({ frame: 'all', background: '#081818' }) // { png: 'iVBOR…', width: 394, height: 64, scale: 2, frames: [0,1,2,3,4,5] }
```

브리지(`src/debug/types.ts`의 `BRIDGE_*`): 개발 모드 탭은 같은 출처 `/__pxe_mcp/status`(Vite 플러그인)로 MCP 서버가 떠 있는지 묻고, 떠 있으면 `ws://127.0.0.1:5199/`에 접속해 `hello`를 보낸다. 서버는 `{kind:'request', id, method, params, label}`을 보내고 탭은 `window.__pxe[method](...params)` 결과를 `{kind:'response', id, ok, result | error}`로 돌려준다. `method`는 `BRIDGE_METHODS` 목록 안에서만 받는다.

### 8-2. 개정 6: 훅 버전 3과 자동화 경로 규칙

`version`은 `PXE_HOOK_VERSION`(3)이다. 버전 2 탭(개정 6 전 코드로 연 탭)은 브리지 서버가 호환되지 않는 탭으로 보고 쓰지 않는다.

| 함수·필드 | 바뀐 점 | 쓰는 곳 |
| --- | --- | --- |
| `summary().noticeSeq` | 지금 알림의 `seq`, 없으면 `null` | `McpToolKit.changeInfo`: 결과 `notice`를 그 호출이 만든 알림으로 한정한다 |
| `summary().autosave` | `{bannerVisible, savedAt}`. 브라우저 조립 코드가 `DebugDeps.autosave`로 넘긴다. 헤드리스·테스트는 `DEBUG_AUTOSAVE_NONE` | `editor_status`, `autosave_resolve` 사전 확인 |
| `stroke`, `drawPixelMap` | 활성 트랜잭션(사람이 누른 채 긋는 획)이 있으면 아무것도 하지 않고 `HOOK_STROKE_ACTIVE_MESSAGE`로 ok=false | 실시간 대상의 마지막 안전장치(13-6절) |
| `loadProject(text, {markDirty})` | 적용에 성공하면 저장 안 됨으로 표시한다 | `router.setMode` 옮기기 |
| `run` | 브라우저에서는 자동화 디스패처(파일 액션이 대화상자를 열지 않는다)로 실행한다 | `autosave_resolve`, QA 자동화 |
| `savePalette` | `.gpl`의 `Name:` 줄이 파일 이름 줄기(`fileNameApi.stem`)다 | `palette_save` |

자동화 경로 원칙: 훅과 MCP 도구는 사람의 응답을 기다리는 창(대화상자·파일 선택 창)을 열지 않는다. 브라우저 조립 코드(`main.ts`)는 같은 store·액션 처리기·배너로 파일 처리기를 두 개 만든다. 화면 버튼·메뉴·단축키는 지금처럼 `interactive` 처리기(대화상자 사용)를, 훅은 `interactive: false` 처리기를 쓰는 디스패처를 받는다. 두 처리기의 상태 변화(문서, 배너, 저장 기록)는 같고, 실패를 알리는 방법만 다르다(대화상자 대신 상태 표시줄 오류 알림과 ok=false 결과).

활성 트랜잭션 거부를 `stroke`·`drawPixelMap`에만 두는 이유: 두 함수는 스스로 트랜잭션을 연다. 히스토리는 새 트랜잭션을 열 때 진행 중인 트랜잭션을 조용히 취소하므로(`History.beginTransaction`), 그대로 부르면 사람의 획이 사라지고 화면에는 남는다(N7). `run`·`loadPalette`·`loadProject`는 액션 처리기를 거치며, 액션 처리기는 획을 끝내는 액션(`ENDS_STROKE`) 앞에서 획을 취소하고 화면을 다시 그린다(사람이 획 도중 단축키를 누른 경우와 같은 결과). 실시간 대상에서는 브리지가 이 함수들도 손을 뗄 때까지 기다리므로(13-6절) 사람의 획이 취소되지 않는다. 읽기 함수는 셀을 바꾸지 않으므로 막지 않는다.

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
- (개정 5) MCP 테스트 규칙:
  - 도구 테스트는 `InMemoryTransport.createLinkedPair()`로 SDK `Client`와 서버를 잇고, 대상은 실제 헤드리스 엔진이다. 결과 JSON만 보지 말고 `router.acquire(...)`로 얻은 대상의 `getPixel`·`celHash`·`summary`로 화소와 상태를 직접 확인한다.
  - 파일을 쓰는 테스트는 프로젝트 안 `_workspace/tmp/` 아래에 `fs.mkdtempSync`로 폴더를 만들어 그것을 파일 기준 폴더로 쓰고, 테스트 끝에 지운다. `os.tmpdir()`, `/tmp`, 홈 폴더를 쓰지 않는다.
  - 포트를 여는 테스트는 포트 0(운영체제가 빈 포트 선택)을 쓴다. Vitest가 테스트 파일을 동시에 실행하므로 고정 포트 5199를 쓰면 서로 부딪친다. 포트 사용 중 검사도 먼저 포트 0으로 연 서버의 포트를 쓴다. 서버·소켓·자식 프로세스는 `afterEach`·`afterAll`에서 닫는다.
  - 실행 시간이 걸리는 stdio 테스트(자식 프로세스로 `node --import tsx src/mcp/server.ts` 실행)는 `mcp-server` 항목 하나에만 두고 제한 시간을 20초로 잡는다.
  - (개정 6) 활성 트랜잭션(사람이 누른 채 긋는 획)이 필요한 테스트는 실제 펜 도구 객체의 `down`·`move`를 `toolContext`로 직접 부른다(`_workspace/qa-probes/debug-hook-mcp-midstroke.probe.test.ts`와 같은 조립). 브리지 클라이언트의 대기 규칙은 가짜 `isBusy`·`now`·`timers`로 시험하고 실제 시간을 기다리지 않는다.
  - TS 파일을 Node로 직접 실행하는 명령은 모두 `node --import tsx …`로 쓰고 환경 변수 `TSX_DISABLE_CACHE=1`을 준다(테스트의 자식 프로세스, 수용 기준의 `node --import tsx -e …`). `npx tsx` CLI는 운영체제 임시 폴더(`os.tmpdir()/tsx-<uid>`)에 변환 캐시와 프로세스 간 통신 폴더를 만들므로 쓰지 않는다(D57). 자식 프로세스는 `spawn('node', ['--import', 'tsx', 'src/mcp/server.ts'], {cwd: 프로젝트 루트, env: {...process.env, TSX_DISABLE_CACHE: '1', …}})` 또는 같은 command·args·env의 `StdioClientTransport`로 띄운다.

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
| D29 | (개정 3) 빌드 기록이 있으므로 통과 항목 16개의 정의는 그대로 두고, 수정 항목 6개를 새 웨이브에 더했다. 미완료 항목 6개(core-raster, tools-paint, tools-shape-select, app-file-actions, debug-hook, app-main)는 정의를 고쳐 R3-W1\~R3-W3으로 옮기고, W5(app-main)는 웨이브째 계획 맨 뒤로 옮겼다. 배열 순서: W1, W2, W3, W4, R3-W1, R3-W2, R3-W3, W5 | editor-design 8절(개정): 웨이브 배열 순서가 실행 순서다. 계약 변경(`markDirty`, `createPixelPerfect` 인자)으로 `store.ts`·`raster.test.ts`에 타입 오류가 생기고, 웨이브 게이트가 실패하면 워크플로가 이후 웨이브를 모두 건너뛴다(`pixel-editor-build.js`의 stoppedAt). 그래서 다음 실행의 첫 웨이브(R3-W1)에 그 오류를 고치는 두 항목(core-raster, fix-store-mark-dirty)을 넣었다. 빈 웨이브는 검사기 오류라 W5는 비우지 않고 통째로 옮겼다 | core-raster를 W1에 그대로 두기: 다음 실행의 첫 게이트(W1)가 store.ts 오류로 실패해 모든 웨이브가 멈춘다. 계약을 바꾸지 않기: 결함을 고칠 수 없다 |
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
| D41 | (개정 5) MCP 의존성을 설계 단계에서 설치했다: `@modelcontextprotocol/sdk` 1.32.2, `zod` 4.6.7, `ws` 8.22.0(이상 dependencies), `@types/ws` 8.18.2, `tsx` 4.23.15(이상 devDependencies). npm 캐시는 `_workspace/tmp/npm-cache`에 두었다. `package.json`에 `mcp` 스크립트, 루트에 `.mcp.json`을 만들었다 | `pixel-mcp` 6절. 설치한 SDK의 `McpServer.registerTool`·`InMemoryTransport`·zod 4 스키마 변환을 시제품(`_workspace/tmp/r5/proto-size*.ts`)으로 실행해 `sdk-notes.md`와 같음을 확인했다 | 구현 항목마다 필요한 패키지를 설치하게 하기: 구현 담당은 패키지를 설치하지 않는다 |
| D42 | (개정 5) `src/mcp/` 항목의 `module` 값은 `app`, 브라우저 쪽 `src/debug/` 항목은 `debug`로 적는다 | `validate-plan.mjs`의 module 허용 목록(core·tools·render·io·ui·debug·app)에 `mcp`가 없다. `app`은 조립·입출력 계층이라 Node 서버 조립과 성격이 가장 가깝다. 테스트 필수 여부는 module과 관계없이 모든 MCP 항목에 tests를 넣었다 | 검사 스크립트 고치기: 설계자 범위 밖(하네스 파일). 반환 보고에 피드백으로 적는다 |
| D43 | (개정 5) 브리지 상수·메시지 형식·`BridgeClientApi`는 `src/debug/types.ts`에 두고 `src/mcp/types.ts`가 타입을 다시 내보낸다 | 브라우저 클라이언트가 `BRIDGE_METHODS`·`BRIDGE_STATUS_PATH` 같은 실행 시점 값을 써야 한다. 브라우저 코드는 `src/mcp/`를 값으로 가져오지 못한다(`pixel-mcp` 1-1). 두 계약이 같은 값을 따로 정의하면 어긋날 수 있다 | 상수를 `src/mcp/types.ts`에 두고 브라우저가 import: Node 전용 폴더에 브라우저 번들이 기대게 된다 |
| D44 | (개정 5) 브라우저 탭은 MCP 서버 포트에 바로 접속하지 않고, 같은 출처 `/__pxe_mcp/status`(Vite 개발 서버 플러그인 `src/mcp/dev-status.ts`)로 서버가 떠 있는지 먼저 묻는다. 서버가 있을 때만 WebSocket을 연다 | Chrome은 실패한 WebSocket 접속마다 콘솔 오류를 남긴다. MCP를 쓰지 않는 평소 개발·UX 검토에서 1\~5초마다 오류가 쌓이면 검토 기준(`console_errors` 빈 배열)을 깨뜨린다. 같은 출처 조회는 서버가 없어도 200이라 오류가 없다. 플러그인은 `apply: 'serve'`라 배포 빌드와 관계없다 | 탭이 바로 재접속: 콘솔 오류가 계속 쌓인다. MCP 서버가 페이지를 제공: `npm run dev` 흐름이 바뀐다 |
| D45 | (개정 5) 훅을 버전 2로 올려 `drawPixelMap`·`readPixelMap`·`previewImage`, `summary().effects`, `saveProject({markSaved})`를 더했다. 구현은 `src/debug/hook.ts`와 내부 모듈 `pixel-map.ts`·`preview-image.ts`에 둔다 | 두 대상(헤드리스·실시간)이 같은 코드를 쓴다(`pixel-mcp` 1-2). 브리지 서버가 hello의 hookVersion으로 옛 탭(새로 고치지 않은 탭)을 가려낸다. 미리보기는 캔버스 없이 셀 버퍼에서 만들어 Node와 브라우저 결과가 같다. 통과한 hook.ts를 고치므로 수정 항목 `debug-hook-mcp`를 다음 실행 첫 웨이브(R5-W1)에 둔다(계약을 바꾼 직후 hook.ts 타입 오류 2건) | MCP 서버에서 셀을 읽어 직접 계산: 실시간 대상에서는 셀 버퍼를 통째로 브리지로 옮겨야 하고 같은 기능이 두 곳에 생긴다 |
| D46 | (개정 5) `drawPixelMap`은 일부라도 문서 밖으로 나가면 아무것도 칠하지 않고 허용 범위를 알린다. 숨긴 레이어도 거부한다 | Claude가 잘린 그림을 성공으로 오해하지 않게 한다. 숨긴 레이어 거부는 화면 도구 규칙(명세 2-3)과 같다 | 문서 밖 부분만 잘라 칠하기, 숨긴 레이어에 칠하고 경고만 하기 |
| D47 | (개정 5) 도구의 `layer` 매개변수는 아래(0)부터 센 인덱스만 받는다(레이어 id 문자열은 받지 않는다) | 인덱스·id 유니언은 매개변수마다 JSON 스키마가 80자쯤 늘어 도구 정의 예산(M3, 12,000토큰)을 넘긴다(시제품 측정). `editor_status`가 레이어를 인덱스 순서로 돌려주므로 인덱스만으로 모든 레이어를 고를 수 있다. 훅의 `CelRef`는 숫자 인덱스도 받으므로 그대로 넘긴다 | `pixel-mcp` 3-2의 "인덱스 또는 id": 정의 크기가 커진다 |
| D48 | (개정 5) 도구 31개를 다섯 묶음(파일)으로 나누고, 같은 대상을 다루는 액션은 `op` 열거형 도구 하나로 묶었다. 묶음별 정의 JSON 크기 상한 `MCP_TOOL_JSON_BUDGET`(합계 41,100자 ≈ 11,743토큰)을 계약에 두었다 | 실제 SDK로 잰 크기(설명 200자·매개변수 설명 30자에서 40,517자 ≈ 11,576토큰)가 M3 기준 12,000토큰 근처라, 묶음마다 상한이 없으면 다섯 구현 담당이 각자 설명을 늘려 합계가 넘칠 수 있다. 묶음 테스트가 자기 상한을, `mcp-server` 테스트가 전체 12,000토큰을 확인한다 | 액션마다 도구 하나(55개): 25\~45개 목표를 넘는다. 상한 없이 전체만 검사: 마지막 웨이브에서야 넘친 것을 알게 된다 |
| D49 | (개정 5) 커버리지 연결 중 판단이 필요한 것: `run` → `doc_new`(액션을 실행하는 거의 모든 도구가 쓰며 대표 하나를 적는다), `effects.set` → `effect_outline`(색 교체 도구도 부른다), `document.replace` → `project_open`(문서 객체는 JSON으로 오가지 못해 프로젝트 텍스트로만 바꾼다), `file.new` → `doc_new`, `celCopy` → `export_png`(레이어 하나 내보내기). 제외는 `hover.set`과 `pixelToClient` 둘뿐이다. 아무 액션 JSON이나 받는 범용 실행 도구는 두지 않는다 | `pixel-mcp` 2절 제외 기준(사람 포인터·화면 좌표 전용). 범용 도구가 있으면 Claude가 액션 형식을 추측해야 하고 표가 그 도구 하나를 가리키게 된다 | `run_action` 도구 |
| D50 | (개정 5) `doc_new`·`project_open`은 저장하지 않은 변경(dirty)이 있으면 `discard: true` 없이는 거부한다. `project_save`는 파일을 쓴 뒤 revision이 그대로일 때만 `saveProject({markSaved: true})`로 저장 표시를 한다 | 화면의 새 문서·열기는 확인 대화상자로 작업을 지키는데 MCP에는 대화상자가 없다. 쓰기에 실패했는데 저장됨으로 표시되면 다음 `doc_new`가 작업을 지운다 | 확인 없이 바꾸기, 저장 전에 표시 |
| D51 | (개정 5) 대상 기본값은 `auto`: 도구 호출마다 가장 최근에 접속한 호환 탭이 있으면 실시간, 없으면 헤드리스다. 헤드리스 엔진은 처음 필요할 때 만들고 서버가 끝날 때까지 유지한다. 두 대상의 문서는 따로이며 `editor_target {transfer: true}`가 프로젝트 텍스트로 옮긴다. 대상이 바뀐 첫 호출 결과에 `targetSwitched` 문구를 붙인다 | 사용자가 정한 연결 방식(두 방식 모두, 탭이 있으면 탭)과 `pixel-mcp` 1-2. Claude가 모르는 사이 다른 문서를 고치는 일을 결과 문구로 막는다 | 탭이 연결되면 헤드리스 문서를 자동으로 옮기기: 사용자가 탭에서 하던 작업을 덮어쓸 수 있다 |
| D52 | (개정 5) 브리지 포트는 `127.0.0.1:5199`(환경 변수 `PXE_MCP_PORT`), WebSocket Origin은 `http://localhost:*`·`http://127.0.0.1:*`만 받는다. 포트가 사용 중이면 실시간만 끄고 헤드리스로 계속한다 | 5173(개발 서버 기본)·5180(UX 검토 개발 서버)과 겹치지 않는다. 다른 웹 페이지가 접속해 명령을 가로채지 못하게 한다(`pixel-mcp` 4절). 같은 프로젝트에서 Claude Code 세션 두 개를 띄워도 두 번째가 시작된다(L6) | 빈 포트 자동 선택: 브라우저가 포트를 알 방법이 없다 |
| D53 | (개정 5) `autosave_resolve`는 실시간 대상에서만 동작한다. 헤드리스 엔진의 디스패처는 파일 액션을 실행하지 않고 "실시간 대상(브라우저 탭)에서만" 문구로 ok=false를 돌려준다 | 자동 저장 기록은 브라우저 localStorage에만 있다. 훅의 `run`은 `autosave.*`를 막지 않으므로 탭에서는 복원 배너와 같은 경로로 실행된다 | 헤드리스에 가짜 저장소 두기: 쓸모없는 기록이 생긴다 |
| D54 | (개정 5) `export_sheet`는 PNG 경로 옆에 같은 이름의 `.json`을 쓰고, JSON `meta.image`를 실제 PNG 파일 이름으로 바꿔 쓴다. 두 파일의 덮어쓰기 검사를 모두 끝낸 뒤에 쓴다 | 훅의 시트 JSON은 문서 이름 줄기(`{줄기}-sheet.png`)를 `meta.image`에 넣는데, MCP는 사용자가 정한 경로에 쓴다. 엔진이 JSON을 읽을 때 `meta.image`로 PNG를 찾는다. 한 파일만 쓰고 실패하면 짝이 맞지 않는 파일이 남는다 | 훅 이름 그대로 두기 |
| D55 | (개정 5) 계획 배치: R5-W1(훅 수정·파일·브리지 서버·브리지 클라이언트·도구 도우미) → R5-W2(헤드리스·라우터·브라우저 조립) → R5-W3(도구 묶음 다섯 개) → R5-W4(서버 조립, README). 통과 항목 정의는 고치지 않고, 통과 항목 파일(`hook.ts`·`hook.test.ts`·`main.ts`)은 새 수정 항목의 owns에 넣었다 | editor-design 8절 개정 규칙. 계약 변경으로 생긴 타입 오류(hook.ts 2건)를 고치는 항목이 첫 웨이브에 있어야 웨이브 게이트가 통과한다. 같은 웨이브끼리 import하지 않도록 테스트에서 가짜를 쓰는 곳을 5절에 적었다 | 훅 수정을 도구와 같은 웨이브에 두기: 도구 테스트가 같은 웨이브 파일을 쓰게 된다 |
| D56 | (개정 5) 브라우저 확인 자료를 설계자가 만들었다: `_workspace/qa-probes/browser/r5-mcp-idle.mjs`(서버 없을 때 30초 콘솔 오류 0건), `r5-mcp-connect.mjs`(브리지 서버만 띄웠을 때 연결 표시), `r5-live-browser.mjs`와 `_workspace/qa-probes/mcp/r5-live.json`(MCP 검토 L1\~L5와 같은 흐름) | 항목 검증과 통합 검증이 같은 판정 기준을 쓰게 한다. 3단계 MCP 검토(`pixel-mcp-review` 5절)의 시간표 방식과 같다 | 수용 기준을 문장으로만 쓰기 |
| D57 | (개정 5) 시작 명령을 `npx tsx src/mcp/server.ts` 대신 `node --import tsx src/mcp/server.ts`로 하고 `TSX_DISABLE_CACHE=1`을 준다(`.mcp.json`의 `command`·`args`·`env`, `npm run mcp`) | `npx tsx` CLI는 매 실행마다 `os.tmpdir()/tsx-<uid>` 폴더를 만들고(캐시를 꺼도 프로세스 간 통신용 폴더가 생긴다) 자식 node 프로세스를 하나 더 띄워 신호를 중계한다. `node --import tsx`는 같은 tsx 변환(확장자 없는 import, 빌드 없음)을 프로세스 하나로 하고 임시 폴더를 만들지 않는다. 설계 때 확인: 헤드리스 시제품 0.17초, stdout을 stderr로 돌린 뒤 확장자 없는 동적 import 정상, `-e`의 동적 import 정상, 실행 뒤 `tsx-501` 폴더 없음. `pixel-mcp` 스킬 6절의 기본 명령(`npx tsx`)과 다르다 | `npx tsx` 그대로 쓰기: 프로젝트 규칙(시스템 임시 폴더를 쓰지 않는다)에 어긋난다 |
| D58 | (개정 6) 훅을 버전 3으로 올려 `summary().noticeSeq`·`autosave`, `loadProject(text, {markDirty})`, `stroke`·`drawPixelMap`의 활성 트랜잭션 거부를 더했다. 수정 항목 `fix-hook-v3`(R6-W1) | 계약 변경으로 hook.ts에 TS2739(요약 필드 없음)가 생긴다. 버전을 올려야 브리지 서버가 개정 6 전 탭(대기 규칙이 없는 탭)을 쓰지 않는다. 버전 숫자를 단언하는 통과 항목 테스트 4곳(hook·hook-mcp·bridge-server·router)은 R6-W1 항목이 `PXE_HOOK_VERSION`으로 바꾼다 | 버전 그대로 두기: 새로 고치지 않은 탭이 사람 획을 지우는 옛 동작으로 계속 쓰인다 |
| D59 | (개정 6) 훅·MCP 경로의 파일 액션은 `FileActionDeps.interactive: false` 처리기로 실행한다. `main.ts`가 처리기를 두 개 만들고 훅에는 자동화 디스패처를 넘긴다 | N8의 원인은 훅이 화면과 같은 디스패처를 받아 대화상자를 연 것이다. 처리기 단위로 나누면 대화상자를 여는 모든 경로(failWithDialog 3곳, confirm, pickText)가 한 번에 닫히고, 화면 경로는 바뀌지 않는다. 상태 변화가 같아 사람과 Claude가 같은 결과를 본다 | 액션에 `silent` 필드 더하기: `CoreAction`·`FileAction` 유니언과 통과한 actions.ts·dispatcher.ts를 고쳐야 하고 모든 소비자가 필드를 알아야 한다. 도구에서 배너 상태만 먼저 확인하기: 깨진 기록 경로는 배너가 있어도 대화상자를 연다(r6-autosave C 단계) |
| D60 | (개정 6) 실시간 대상의 사람 획 보호는 브리지 클라이언트가 `canvasInput.isBusy()`가 true인 동안 쓰기 요청을 줄에 두는 방식이다. 50ms마다 확인하고 8초를 넘기면 실행하지 않고 답한다. 읽기는 기다리지 않는다. 대화상자 열림은 조건에 넣지 않는다 | 검증 담당 제안과 같다. 손을 떼는 즉시 실행되어 Claude 호출은 성공하고 사람 획은 실행 취소 한 단계로 남는다. 8초는 서버 제한 10초 안에서 정확한 원인을 알리는 값이다. 읽기를 막지 않아야 Claude가 기다리는 동안 상태를 볼 수 있다. 대화상자는 문서를 쥐고 있지 않고(확인 뒤 액션을 보낸다), 사람이 내보내기 대화상자를 열어 둔 채 자리를 비우면 Claude의 모든 쓰기가 8초마다 실패하게 된다 | 훅에서 획을 거부만 하기: Claude 호출이 사람 획마다 실패해 Claude가 반복해서 다시 불러야 한다. 서버 쪽에서 기다리기: 서버는 탭의 포인터 상태를 모른다. 사람 획을 강제로 끝내고(commit) 실행: 사람이 의도하지 않은 지점에서 획이 끊긴다 |
| D61 | (개정 6) B42는 `McpToolKit.fail(message, acquired?)`와 `afterAcquire(acquired, run)`를 계약에 두고, 다섯 도구 묶음이 acquire 뒤 모든 실패에 쓰게 했다. 결과 `notice`는 `summary().noticeSeq` 비교로 그 호출이 만든 알림만 싣는다(MCP 검토 문제 1) | tools-doc의 `failAfter`는 한 파일에만 있어 같은 틈이 다른 묶음 63곳에 남았다(계약 메모 `tools-doc`). 도우미에 두면 한 번 고쳐 다섯 묶음이 같이 쓴다. 알림 문구 비교는 같은 문구의 새 알림(예: 외곽선 두 번)을 놓치므로 순번을 쓴다 | 라우터가 switched를 "성공한 호출까지" 미루기: 실패한 첫 호출 뒤 성공한 호출에 바뀐 사실이 실려 Claude가 순서를 잘못 이해한다. 알림 문구 비교: 같은 문구 반복을 놓친다 |
| D62 | (개정 6) `AutosaveHandle.saveNow()`를 더하고 `main.ts`의 `hideBanner`가 dirty일 때 부른다 | 배너 중 작업이 [버리기] 뒤 다음 변경 전까지 기록되지 않는 문제(계약 메모 `app-main` `main.ts:155`)는 N8을 고치며 같은 파일(autosave.ts, main.ts)을 고치므로 함께 푼다. 실시간 MCP 그리기는 배너가 떠 있어도 들어오므로(r6-autosave C 단계) 이 경로가 더 자주 생긴다 | `start`가 바로 쓰게 바꾸기: 통과 항목 테스트(start는 바로 쓰지 않는다)가 깨지고, 배너 없이 시작할 때도 쓰기가 생긴다 |
| D63 | (개정 6) bridge-client.ts, router.ts와 둘의 테스트, live.test.ts를 수정 항목 하나(`fix-live-busy-transfer`)에 맡겼다 | live.test.ts가 bridge-client.ts와 router.ts를 함께 import하고, router의 옮기기 거부가 live.test.ts의 옮기기 시험 결과를 바꾼다. 나누면 같은 웨이브 import 금지에 걸리거나 한 항목이 다른 항목의 변경 때문에 테스트가 실패한다 | 두 항목으로 나누고 live.test.ts를 R6-W2에 두기: R6-W1 게이트에서 live.test.ts가 실패한다 |
| D64 | (개정 6) `autosave_resolve`는 실시간 대상에서 `summary().autosave.bannerVisible`이 false면 run 없이 실패한다. 이 사전 확인은 `fix-tools-doc`(R6-W2)에 있고, 배너 상태를 넘기는 `fix-app-main-automation`과 같은 웨이브다 | 사전 확인 코드는 가짜 대상으로 시험할 수 있어 브라우저 조립을 기다리지 않는다. 브라우저 확인(`toolsDoc` 묶음)은 두 항목이 끝난 R6-W2 뒤에 한다 | 사전 확인 없이 자동화 디스패처의 실패 문구만 쓰기: 문구가 "기록이 없다"여서 배너가 이미 닫혔다는 사실을 알 수 없다 |
| D65 | (개정 6) N9는 `TargetSwitchOptions.discard`로 처리한다. 옮길 곳이 dirty면 discard 없이 거부하고 모드도 바꾸지 않는다. 옮긴 문서는 `loadProject(text, {markDirty: true})`로 저장 안 됨으로 표시한다. 라우터는 실시간 탭 번호가 바뀌어도 `switched`를 낸다(계약 메모 `mcp-router`) | `doc_new`·`project_open`과 같은 규칙(D50)이라 Claude가 새로 배울 것이 없다. 모드만 바뀌고 문서는 그대로인 중간 상태를 만들지 않는다. 옮긴 문서가 저장됨으로 보이면 다음 `doc_new`가 확인 없이 지운다. 탭이 바뀌면 다른 문서이므로 종류가 바뀐 경우와 같은 이유로 알린다 | 옮기기 전에 탭 문서를 자동으로 파일에 백업: 사용자가 모르는 파일이 생긴다 |
| D66 | (개정 6) 팔레트에 같은 색을 두 칸에 두지 않는다. `palette_edit set`·`doc_new palette`는 첫 위치만 남기고 `skippedDuplicates`를 알린다. `update`로 다른 칸에 있는 색을 넣으면 바꾸지 않고 `changed: false`다 | `add`(이미 있으면 changed false)와 `palette_load`(중복 제거 수)가 이미 이 규칙이다(MCP 검토 문제 3). 문자 격자의 범례가 팔레트 순서로 문자를 고르므로 같은 색이 두 문자로 보이면 Claude가 다른 색으로 오해한다. 도구에서만 거르고 액션(`palette.set`)은 바꾸지 않는다(통과 항목 core-actions를 고치지 않는다. 화면 팔레트 패널에는 목록 지정 경로가 없다) | 액션 처리기에서 거르기: 통과 항목과 테스트를 고쳐야 하고 개정 범위가 core로 넓어진다 |
| D67 | (개정 6) 실행 취소가 선택 영역·활성 레이어·프레임을 되돌리지 않는 동작(MCP 검토 문제 2)은 바꾸지 않고, `edit_undo`·`edit_redo` 결과에 그 세 값을 넣는다. 안내문에 한 문장을 더했다 | 화면 에디터의 핵심 히스토리 동작이고 명세 9절에 적힌 알려진 제약이다. Claude는 결과로 지금 상태를 바로 확인할 수 있다 | 히스토리에 선택·활성 값 기록: core 히스토리·명령·store를 모두 고쳐야 한다 |
| D68 | (개정 6) 도구 정의 크기 상한 `MCP_TOOL_JSON_BUDGET`은 바꾸지 않았다. 새 설명(discard, 배너, maxSize, 원본 먼저 내보내기, set 중복)은 각 묶음이 기존 설명을 줄여 상한 안에 넣는다 | 개정 5 결과가 11,103/12,000토큰이다. 묶음 테스트가 상한 값을 그대로 단언하므로 상한을 바꾸면 통과 항목 테스트 5개를 함께 고쳐야 한다. 안내문(`MCP_SERVER_INSTRUCTIONS`)은 도구 정의 크기에 들지 않고 1,569자다(요구 문자열 검사 통과) | 상한 늘리기: 전체 12,000토큰 기준(M3)에 여유가 없다 |
| D69 | (개정 6) `src/mcp/`는 계속 `src/debug/types.ts`의 값만 가져오고, 훅 구현이 쓰는 렌더 모듈은 `render/viewport.ts` 같은 DOM 없는 순수 모듈만 쓴다 | 헤드리스 엔진이 Node에서 훅을 설치하므로 훅이 DOM 모듈을 가져오면 서버가 시작하지 못한다. 개정 6의 훅 변경(store·history만 씀)은 이 조건을 지킨다 | |
| D70 | (개정 6) N7·N8 재현 자료 가운데 `qa-int-r5-autosave.mjs`는 고친 뒤 그대로 다시 실행해 판정하고, `qa-int-r5-midstroke.mjs`는 같은 조작을 하는 `r6-midstroke`로 대신한다. 세 종류의 새 자료(`r6-midstroke`, `r6-autosave`, `r6-transfer`)와 실행·판정 스크립트(`r6-run.sh`, `r6-check.mjs`)를 설계자가 만들어 모든 R6 항목의 `(브라우저)` 수용 기준에 넣었다 | r5-midstroke 브라우저 스크립트는 버튼을 누른 채 MCP 화소가 칠해지기를 20초 기다린다. 고친 뒤에는 손을 뗄 때까지 칠하지 않으므로(의도한 동작) 그 스크립트는 끝나지 않는다. 새 자료는 같은 조작(펜 획 도중 draw_pixel_map, 10초 누르기)을 하고 고친 동작을 판정한다. 묶음을 나눠 각 항목이 자기 변경으로 성립하는 묶음만 항목 검증 때 확인하게 했다 | r5 자료를 고쳐 쓰기: 통합 검증 담당의 원본 재현 기록이 바뀐다 |
| D71 | (개정 6) 계획 배치: R6-W1(타입·테스트 오류를 고치는 다섯 항목: 훅, 도구 도우미, 파일 액션, 브리지 서버 테스트, 브리지 클라이언트·라우터) → R6-W2(브라우저 조립, 도구 묶음 다섯 개) → R6-W3(README) | 계약 변경 직후 타입 오류 4건과 테스트 실패 5건이 모두 R6-W1 항목의 owns에 있다. 도구 묶음은 tool-kit·router의 새 함수를 쓰므로 R6-W2다. main.ts는 hook.ts·file-actions.ts·bridge-client.ts의 새 기능을 연결하므로 R6-W2다. 같은 웨이브끼리 import하지 않는다(tool-kit.test.ts는 가짜 대상, live.test.ts는 헤드리스·서버 조립을 거쳐 간접으로만 hook.ts를 쓴다) | |

## 12. 웨이브 구성

개정 6의 배열 순서(실행 순서)다. "실행"은 다음 구현 실행에서 실제로 구현되는 항목이다(통과 항목은 건너뛴다). 상태는 `_workspace/02_build_status.json` 기준이다.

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
| R4-W1 편집 캔버스 포인터 좌표 수정(N5·N6) | 1 | fix-canvas-pointer-mapping | 통과 |
| R5-W1 훅 버전 2와 MCP 기초 | 5 | debug-hook-mcp, mcp-files, mcp-bridge-server, debug-bridge-client, mcp-tool-kit | 모두 통과 |
| R5-W2 헤드리스 대상·대상 고르기·브라우저 조립 | 3 | mcp-headless, mcp-router, app-main-mcp-bridge | 모두 통과 |
| R5-W3 MCP 도구 묶음 | 5 | tools-doc, tools-draw, tools-struct, tools-read, tools-file | 모두 통과 |
| R5-W4 MCP 서버 조립과 안내 | 2 | mcp-server, readme-mcp | 모두 통과 |
| R6-W1 계약 변경 오류 해소와 실시간 안전 기초 | 5 | fix-hook-v3, fix-mcp-tool-kit, fix-file-actions-quiet, fix-bridge-server-tests, fix-live-busy-transfer | 실행. 통과 항목 debug-hook·debug-hook-mcp(hook.ts와 테스트), mcp-tool-kit, app-file-actions(file-actions.ts·autosave.ts), mcp-bridge-server(테스트만), debug-bridge-client·mcp-router·mcp-server(live.test.ts)의 파일을 고친다 |
| R6-W2 브라우저 조립과 도구 묶음 수정 | 6 | fix-app-main-automation, fix-tools-doc, fix-tools-draw, fix-tools-struct, fix-tools-read, fix-tools-file | 실행. app-main·app-main-mcp-bridge(main.ts), app-main(app.test.ts), tools-*의 파일을 고친다 |
| R6-W3 README 안내 | 1 | fix-readme-mcp-r6 | 실행. readme-mcp의 README.md를 고친다 |

(브라우저) 수용 기준은 W5가 끝나야 확인할 수 있다. 항목 검증 단계에서는 코드 경로를 `파일:줄`로 확인하고, 3단계 통합 검증·UX 검토에서 다시 확인한다.

개정 3 직후 `npm run typecheck`는 오류 7건으로 실패한다: `src/core/raster.test.ts` 6건(TS2554, core-raster가 고친다), `src/core/store.ts` 1건(TS2741, fix-store-mark-dirty가 고친다). 두 항목 모두 R3-W1에 있어 R3-W1 게이트에서 해소된다. `npm test`와 `npm run build`는 통과한다.

개정 4 직후 `npm run typecheck`는 오류 0건으로 통과한다. 계약 `src/render/types.ts`에 상수 `LAYOUT_UNITS_PER_DEVICE_PX` 하나를 더하고 주석만 고쳤기 때문이다. R4-W1은 다음 실행의 첫 웨이브이자 유일한 실행 웨이브다.

개정 5 직후 `npm run typecheck`는 오류 2건으로 실패한다: `src/debug/hook.ts(191,5)` TS2741(`DebugSummary.effects` 없음), `src/debug/hook.ts(376,5)` TS2322(`version` 1이 2가 아님). 이 두 오류를 고치면 새 훅 함수 세 개가 없다는 오류가 이어서 나온다. 모두 R5-W1의 `debug-hook-mcp`가 고친다. `npm test`와 `npm run build`는 통과한다(실행 시점의 hook.ts는 그대로라 hook.test.ts의 버전 1 기대도 통과한다).

개정 6 직후 `npm run typecheck`는 오류 4건으로 실패한다: `src/app/autosave.ts(85,3)` TS2741(`saveNow` 없음, fix-file-actions-quiet), `src/debug/hook.ts(196,5)` TS2739(`noticeSeq`·`autosave` 없음, fix-hook-v3), `src/mcp/tool-kit.test.ts(31,3)` TS2739(같은 필드, fix-mcp-tool-kit), `src/mcp/tool-kit.ts(123,14)` TS2741(`afterAcquire` 없음, fix-mcp-tool-kit). `npm test`는 5건 실패한다(훅 버전 3을 2로 단언: hook.test.ts·hook-mcp.test.ts는 fix-hook-v3, bridge-server.test.ts 2건은 fix-bridge-server-tests, router.test.ts 1건은 fix-live-busy-transfer). 모두 R6-W1 항목의 owns에 있어 R6-W1 게이트에서 해소된다. `npm run build`는 통과한다.

## 13. MCP 서버(개정 5)

Claude Code가 에디터의 모든 기능을 쓰게 하는 MCP 서버다. 규칙의 근거는 `pixel-mcp` 스킬이고, 계약은 `src/mcp/types.ts`(도구 이름·커버리지 표·대상·서버 API)와 `src/debug/types.ts`(훅 버전 3·브리지)다. 개정 6에서 실시간 탭 공동 편집 규칙을 13-6절에 더했다.

### 13-1. 구조와 흐름

```text
Claude Code ──stdio──> src/mcp/server.ts → runtime.ts → create-server.ts(McpServer, 도구 31개)
                                                        │
                    도구 처리 함수(tools-*.ts) → router.acquire(도구 이름)
                                                        ├─ auto/live + 호환 탭 있음 → bridge-server.target(label)
                                                        │      └─ ws://127.0.0.1:5199 ──> 브라우저 탭 bridge-client.ts → window.__pxe[method](...params)
                                                        └─ 그 밖 → 헤드리스 엔진(headless.ts: store + tools + debugApi.install)
                    파일 읽기·쓰기는 대상과 관계없이 서버(files.ts)가 한다. 탭에서는 base64·텍스트만 받아 온다

브라우저(npm run dev, 개발 모드만): main.ts → hook 설치 → bridge-client.start
  1~5초마다 GET /__pxe_mcp/status(Vite 플러그인 dev-status.ts가 127.0.0.1:5199/__pxe_mcp/health를 대신 조회)
  available이면 WebSocket 접속 → hello{hookVersion, pageUrl} → 요청마다 훅 함수 실행 → response
  연결 중에는 상태 표시줄 끝에 "Claude 연결됨"(#pxe-mcp-status), 연결·끊김 때 알림
```

- 서버는 stdin이 닫히면 브리지를 닫고 끝난다. 시작은 브리지 포트 열기(실패해도 계속)와 stdio 연결뿐이고, 헤드리스 엔진은 첫 도구 호출 때 만든다.
- 실시간 대상에서 훅 함수는 탭 안에서 실행되므로, Claude의 편집은 그 탭의 실행 취소 기록에 사람의 편집과 함께 쌓이고 화면에 바로 보인다. (개정 6) 사람이 캔버스를 누르고 있는 동안 쓰기 요청은 탭 안 줄에서 기다린다(13-6절).

### 13-2. 도구 공통 규칙

1. 처리 순서: `kit.guard(async (args) => { … })` 안에서 acquire 전 입력 검사(실패면 `return kit.fail(문구)`) → `const acq = deps.router.acquire('도구 이름')` → `return kit.afterAcquire(acq, async () => { const t = acq.target; const before = await t.summary(); 입력 검사(실패면 return kit.fail(문구, acq)) → 훅 함수 호출 → return kit.ok(acq, { ...(await kit.changeInfo(t, before)), ...도구별 값 }) })`. 읽기 도구(`readOnly`)는 `changeInfo`를 넣지 않는다. (개정 6) acquire 뒤의 실패는 모두 `acq`를 넘겨 대상 변경 알림을 잃지 않는다(B42).
2. 실행 취소 단위: 도구 호출 하나는 실행 취소 기록을 최대 하나 남긴다. 기록이 남지 않는 상태 변경(선택, 색, 도구 옵션, 효과 설정, 활성 레이어·프레임)은 한 호출에서 여러 액션을 불러도 된다.
3. 레이어는 아래(0)부터 센 인덱스다. 훅 함수의 `CelRef.layer`에는 숫자를 그대로 넘기고, 액션에 `layerId`가 필요하면 `before.layers[index].id`를 쓴다. 범위 밖이면 `kit.layerError` 문구로 실패한다. 프레임도 같다(`kit.frameError`).
4. `op` 도구: op마다 쓰는 필드는 13-3 표대로다. 필요한 필드가 없으면 "op 'move'에는 layer와 toIndex가 필요하다" 형식으로, 그 op가 쓰지 않는 필드를 주면 "op 'add'는 name을 받지 않는다(이름은 op 'set_props'로 바꾼다)" 형식으로 실패한다. 무시하고 넘어가면 Claude가 값이 적용됐다고 오해한다.
5. 범위가 고정된 값(문서 크기 1\~512, 배율, 프레임 시간 등)은 zod `min`·`max`로 막고, 문서 크기·레이어 수처럼 실행 시점에 정해지는 범위는 처리 함수에서 검사해 허용 범위를 문구에 넣는다.
6. 액션 결과가 ok=false면 `kit.fail(그 message)`이다. ok=true인데 message가 있으면(변화 없음 등) 결과에 `message`로 넣는다.
7. 결과 공통 필드: `ok`, `target`('headless'·'live'), 바꾸는 도구는 `changed`·`revision`·`undoDepth`·`redoDepth`·`dirty`·`notice`, 대상이 바뀐 첫 호출은 성공·실패와 관계없이 `targetSwitched`. (개정 6) `notice`는 그 호출 동안 `noticeSeq`가 바뀐 경우의 알림 문구이고, 아니면 `null`이다. 앞 호출이나 사람이 띄운 알림을 이번 결과로 오해하지 않게 한다.
8. 설명: 도구 설명은 평균 200자 안팎으로, 하는 일 → 돌려주는 값 → 생략 시 기본값·좌표·색 → 관련 도구 순서로 쓴다. 매개변수 설명은 30자 안팎으로 단위·범위·생략 시 값을 쓴다. 묶음 정의 크기는 `MCP_TOOL_JSON_BUDGET` 안이어야 한다.
9. 모든 문구는 한국어다. 형식: 무엇이 틀렸는지 + 허용 범위·있는 값 + 고칠 방법(필요하면 다른 도구 이름).

### 13-3. 도구별 명세

입력의 괄호는 범위와 생략 시 값이다. "색"은 `#rrggbb` 또는 `#rrggbbaa`(`kit.schemas.color`)다.

**doc 묶음(tools-doc.ts, 8개)**

| 도구 | 입력 | 동작 | 결과에 더하는 값 | 실패 |
| --- | --- | --- | --- | --- |
| editor_status | 없음 | `router.status()`. current가 null이 아니면 acquire해 `summary()`(hover 제외) | `status`(mode, current, reason, live{port, listening, error, tabs}), `summary`(current가 null이면 null) | 없음 |
| editor_target | mode(필수 auto·headless·live), transfer(기본 false), discard(기본 false, 개정 6) | `router.setMode(mode, {transfer, discard})`. 옮길 곳이 dirty면 discard 없이 거부하고 모드도 그대로(13-6절) | `mode`, `current`, `transferred`, `message`, `status` | live인데 호환 탭 없음(`npm run dev` 안내), 옮길 곳 저장 안 됨(`TARGET_TRANSFER_DIRTY_MESSAGE`, `project_save`·`discard: true` 안내), 문서 옮기기 실패 |
| doc_new | width·height(필수 1\~512), name(1\~64자, 기본 sprite), palette(색 1\~256개, 기본 기본 팔레트 15색), discard(기본 false) | dirty이고 discard가 아니면 거부. (개정 6) palette의 같은 색은 첫 위치만 남긴다. `run({type:'document.new', options})` | `width`, `height`, `name`, palette를 준 경우 `skippedDuplicates`(개정 6) | dirty(revision과 `project_save` 또는 `discard: true` 안내) |
| doc_rename | name(필수 1\~64자) | `document.rename` | `name` | |
| edit_undo | steps(1\~50, 기본 1) | undoDepth가 0이 될 때까지 최대 steps번 `edit.undo` | `undone`(실제 횟수), (개정 6) `activeLayerIndex`, `activeFrame`, `selection`(실행 취소는 이 셋을 되돌리지 않는다) | undoDepth 0("되돌릴 단계가 없다") |
| edit_redo | steps(1\~50, 기본 1) | 같은 방식으로 `edit.redo` | `redone`, (개정 6) `activeLayerIndex`, `activeFrame`, `selection` | redoDepth 0 |
| notice_set | op(필수 show·clear), text(show에 필수 1\~200자), level(info·warn·error, 기본 info) | `notice.show` / `notice.clear` | | show에 text 없음 |
| autosave_resolve | op(필수 restore·discard) | 헤드리스면 `run`이 디스패처 문구로 실패. (개정 6) 실시간이면 `before.autosave.bannerVisible`이 false일 때 run 없이 실패, true면 `run({type:'autosave.restore'})` / `autosave.discard`(자동화 디스패처라 대화상자 없음) | (개정 6) `autosave`(실행 뒤 배너 상태) | 헤드리스(실시간 대상에서만), 배너 없음(`배너`, `summary.autosave`), 깨진 기록(디스패처 문구, 배너 유지) |

**draw 묶음(tools-draw.ts, 7개)**

| 도구 | 입력 | 동작 | 결과에 더하는 값 | 실패 |
| --- | --- | --- | --- | --- |
| draw_pixel_map | rows(필수 1\~512행, 각 1\~512자, 모두 같은 길이), legend(필수, 문자 하나 → 색 또는 null), x·y(0\~511, 기본 0), layer, frame | `drawPixelMap({rows, legend, x, y}, {layer, frame})` | `pixelsChanged`(바뀐 화소 수. 공통 필드 `changed`는 revision이 바뀌었는지다) | 훅 문구(행 길이, 모르는 문자와 위치, 색 형식, 허용 x·y 범위, 숨긴 레이어) |
| draw_stroke | tool(필수: pen·eraser·fill·line·rect·ellipse·eyedropper·select·move), points(필수 1\~4096개, {x, y}), color(주 색으로 쓸 색), layer, frame | 모든 점이 문서 안인지 검사(몇 번째 점인지 문구에) → layer가 활성과 다르면 `layer.select`, frame이 다르면 `frame.select`, color가 있으면 `color.setPrimary` → `stroke(tool, points)`. 점 하나는 클릭, 두 점은 시작·끝(직선·도형·선택·이동), 여러 점은 끌기 경로다. 도구 옵션(브러시 크기·픽셀 퍼펙트·대칭·채우기 방식·도형 채움)은 `tool_set` 값이 적용된다 | `tool`, `activeLayerIndex`, `activeFrame`, `primary`, `selection` | 점 범위, 도구 결과 문구 |
| selection_edit | op(필수 set·all·clear·delete·move), x·y·width·height(set에 필수), dx·dy(move에 필수, 둘 다 0이면 실패) | 활성 레이어·프레임에서 동작. set: 사각형이 문서와 겹치는지 검사 → `selection.set`. all·clear·delete: `selection.selectAll`·`clear`·`delete`. move: \|dx\| ≤ W−1, \|dy\| ≤ H−1 검사 → 시작점 sx = (dx < 0 ? W−1 : 0), sy = (dy < 0 ? H−1 : 0) → `stroke('move', [{x: sx, y: sy}, {x: sx+dx, y: sy+dy}])`. 선택 영역이 없으면 셀 전체가 움직인다 | `selection` | 선택 없이 delete, 범위 |
| effect_outline | placement(outside·inside), neighbors(4·8), color, scope(cel·layer·frame·all). 생략한 값은 지금 효과 설정 | 준 값이 있으면 `effects.set({outline: 지금 설정과 합친 값, scope})` → `outline.apply {}`. 선택 영역이 있으면 그 안만 바뀐다 | `effects`(적용한 설정), `notice`(칠한 화소 수) | 액션 문구 |
| effect_replace_color | from·to(필수 색), scope | `effects.set({replace: {from, to}, scope})` → `colorReplace.apply {}` | `effects`, `notice` | from과 to가 같음 등 액션 문구 |
| color_set | primary, secondary, swap(true면 맞바꿈). 하나 이상 | `color.setPrimary` → `color.setSecondary` → `color.swap` 순서 | `primary`, `secondary` | 값 없음 |
| tool_set | tool, brushSize(1\~4), pixelPerfect, fillMode(contiguous·global), shapeFilled, symmetry, symmetryAxis2(0\~1022 정수 또는 null=가운데). 하나 이상 | `tool.select` → `toolOptions.set({patch})`. symmetryAxis2는 0\~2(W−1) 검사 | `tool`, `toolOptions` | 값 없음, 축 범위 |

**struct 묶음(tools-struct.ts, 6개)**

| 도구 | 입력 | 동작 | 결과에 더하는 값 | 실패 |
| --- | --- | --- | --- | --- |
| layer_edit | op(필수 add·remove·move·select·set_props), layer, toIndex(0\~255), name(1\~64자), visible, opacity(0\~1) | add: `layer.add`(활성 레이어 바로 위에 만들고 선택). remove: `layer.remove {layerId: layer 또는 활성}`. move: `layer.move {layerId, toIndex}`(둘 다 필수). select: `layer.select`(layer 필수). set_props: `layer.setProps {layerId?, props}`(name·visible·opacity 중 하나 이상) | `layers`([{index, id, name, visible, opacity}], 0이 맨 아래), `activeLayerIndex` | 레이어 범위(목록), 마지막 레이어 삭제, op별 필드 |
| frame_edit | op(필수 add·duplicate·remove·move·select·prev·next·set_duration), frame, to(0\~9999), ms(10\~65535) | add·duplicate: frame이 있으면 먼저 `frame.select` → `frame.add`·`frame.duplicate`(그 뒤에 넣고 선택, 시간은 같다). remove: `frame.remove {index: frame}`. move: `frame.move {from: frame 또는 활성, to}`(to 필수). select: `frame.select`(frame 필수). prev·next. set_duration: `frame.setDuration {index: frame, ms}`(ms 필수) | `frames`([{index, duration}]), `activeFrame` | 프레임 범위, 마지막 프레임 삭제 |
| palette_edit | op(필수 add·remove·move·update·set), color, colors(1\~256개), index(0\~255), to(0\~255) | add {color}, remove {index}, move {from: index, to}, update {index, color}, set {colors}. (개정 6) 같은 색은 두 칸에 두지 않는다: set은 첫 위치만 남기고, update로 다른 칸에 있는 색을 넣으면 액션 없이 `changed: false`와 그 칸 번호 문구 | `palette`, set이면 `skippedDuplicates`(개정 6) | 인덱스 범위(0\~n−1), op별 필드 |
| view_set | op(set·zoom_in·zoom_out·toggle_grid, 기본 set), zoom(1\~64, `ZOOM_LEVELS` 값만), panX·panY(−65536\~65536 정수), showGrid | set: `view.set {patch}`(하나 이상). 나머지는 `view.zoomIn`·`zoomOut`·`toggleGrid` | `view` | 줌 단계 밖(단계 목록) |
| onion_set | op(set·toggle, 기본 set), enabled, before·after(0\~3), opacity(0\~1) | `onion.set {patch}` / `onion.toggle` | `onion` | |
| preview_set | op(set·toggle_play, 기본 set), playing, background('checker' 또는 색), scale(1·2·4) | `preview.set {patch}`(배경은 `{kind:'checker'}` 또는 `{kind:'color', color}`) / `preview.togglePlay`. 헤드리스에서는 상태 값만 바뀐다 | `preview` | |

**read 묶음(tools-read.ts, 4개, 모두 readOnly)**

| 도구 | 입력 | 동작 | 결과에 더하는 값 | 실패 |
| --- | --- | --- | --- | --- |
| read_pixel_map | x·y(0\~511, 기본 0), width·height(1\~512, 기본 문서 끝까지), layer, frame, source(cel·composite, 기본 cel) | `readPixelMap(...)` | `rect`, `rows`, `legend`, `truncatedFrom`, 잘렸으면 `hint`(나머지를 읽을 x·y 값) | 영역이 문서 밖(문서 크기) |
| pixel_read | points(필수 1\~256개), layer, frame, source(cel·composite) | 점 검사 → `getPixel(x, y, {layer, frame})` / `getCompositePixel(x, y, frame)` | `source`, `pixels`([{x, y, color}]) | 점 범위 |
| cel_inspect | layer, frame, scope(cel·document, 기본 cel) | cel: `celHash`·`alphaStats`·`colorCounts`(그 셀). document: `colorCounts('all')`(모든 셀 합계), `alphaStats('composite')`(활성 프레임 합성) | cel: `hash`, `alpha`, `colors`. document: `colors`, `activeFrameAlpha` | |
| view_image | frame(0\~9999 또는 'all'), layer, background(checker·transparent·색, 기본 checker), grid(기본 true), maxSize(64\~1024, 기본 512) | `previewImage(...)` → `kit.image` | `width`, `height`, `scale`, `frames` | 크기 상한(2048) |

**file 묶음(tools-file.ts, 6개)**

| 도구 | 입력 | 동작 | 결과에 더하는 값 | 실패 |
| --- | --- | --- | --- | --- |
| project_save | path(필수, `.pxe.json`으로 끝남), overwrite | `files.checkWritable` → `saveProject()` → `files.write` → 그동안 revision이 그대로면 `saveProject({markSaved: true})` | `path`(절대 경로), `bytes`, `dirty` | 확장자, 루트 밖, 덮어쓰기 |
| project_open | path(필수), discard | `files.readText` → dirty 검사 → `loadProject(text)` | `name`, `width`, `height`, `layers`, `frames` | 파일 없음, 읽기 실패 문구, dirty |
| export_png | path(필수 `.png`), scale(1\~16, 기본 1), frame, layer, overwrite | layer 없음: `exportPng({scale, frame})`를 base64 해독. layer 있음: `celCopy({layer, frame})` → `bufferApi.scaleNearest` → `pngApi.encode`(숨긴 레이어도 그 레이어만 내보낸다) → `files.write` | `path`, `bytes`, `width`, `height` | 확장자, 범위, 루트 밖, 덮어쓰기 |
| export_sheet | path(필수 `.png`), scale(1\~16, 기본 1), layout(horizontal·grid, 기본 horizontal), columns(grid에 필수 1\~1024), padding(0\~64, 기본 0), overwrite | JSON 경로 = path의 `.png`를 `.json`으로 → 두 경로 모두 `checkWritable` → `exportSheet(...)` → `json.meta.image = basename(PNG 경로)` → PNG, JSON(`JSON.stringify(json, null, 2)`) 쓰기 | `png`{path, bytes}, `json`{path, bytes}, `size`{w, h}, `frames` | columns 누락, 루트 밖, 덮어쓰기(어느 파일인지) |
| palette_save | path(필수 `.hex`·`.gpl`), format(hex·gpl, 생략하면 확장자), overwrite | `savePalette(format)` → `files.write` | `path`, `bytes`, `colors` | 확장자·format 불일치 |
| palette_load | path(필수), format(생략하면 확장자) | `files.readText` → `loadPalette(text, format)` | `palette` | 파일 없음, 읽기 실패 |

### 13-4. 커버리지 요약

| 대상 | 전체 | 도구 연결 | 제외 | 제외 사유 |
| --- | --- | --- | --- | --- |
| 액션(CoreAction 46 + FileAction 9) | 55 | 54 | 1 | `hover.set`: 사람 포인터가 캔버스 위에서 가리키는 화소(커서 미리보기)라 화면 포인터가 없는 MCP 클라이언트에는 해당 동작이 없다 |
| 훅 함수(PxeDebugApi, version 제외) | 19 | 18 | 1 | `pixelToClient`: 브라우저 화면의 클라이언트 좌표라 화소 좌표로 일하는 MCP 클라이언트에는 쓸 곳이 없다 |

도구 31개: doc 8, draw 7, struct 6, read 4, file 6. 두 표가 가리키지 않는 도구는 `editor_target` 하나다. 대상 전환은 에디터 기능이 아니라 MCP 서버 기능이라 표의 키(액션·훅 함수)가 없다. `mcp-coverage.mjs`는 이 도구를 "표에서 가리키지 않는 도구"로 알리기만 하고 오류로 세지 않는다.

### 13-5. 대상 상태 문구

`router.status().reason`과 `targetSwitched`는 Claude가 다음 행동을 정할 수 있게 쓴다. 수용 기준이 확인하는 낱말은 다음과 같다.

| 경우 | 문구에 들어갈 것 |
| --- | --- |
| auto, 탭 없음 | 헤드리스를 쓰는 이유, `npm run dev`로 에디터를 열면 몇 초 안에 연결된다는 안내 |
| 포트 사용 중 | 포트 번호, 실시간 연결을 끈 사실, `PXE_MCP_PORT` |
| 훅 버전이 다른 탭만 있음 | 탭의 버전과 서버 버전, 탭을 새로 고치라는 안내(`새로 고`) |
| live 고정, 탭 없음(acquire 오류·setMode 실패) | `npm run dev`, `editor_target`과 `auto` |
| 실시간 → 헤드리스로 바뀐 첫 호출(`targetSwitched`) | `헤드리스`, 탭의 문서와 다른 문서라는 사실 |
| 헤드리스 → 실시간으로 바뀐 첫 호출 | `실시간`, 탭 주소 |
| (개정 6) 실시간 탭이 다른 탭으로 바뀐 첫 호출(최신 호환 탭 번호가 바뀜) | `다른 브라우저 탭`, 새 탭 주소, 앞 탭 주소, 앞 탭 문서와 다른 문서라는 사실 |
| (개정 6) 옮기기 거부(옮길 곳 저장 안 됨) | `저장하지 않은 변경`, 옮길 곳 설명, `project_save`, `discard: true` |
| (개정 6) 사람 획 대기 초과(`BRIDGE_BUSY_MESSAGE`) | `그리는 중`, `8초`, 다시 부르라는 안내 |
| (개정 6) 배너 없이 `autosave_resolve` | `배너`, `summary.autosave` |

### 13-6. 실시간 탭 공동 편집 규칙(개정 6)

사람과 Claude가 같은 탭을 편집할 때 사람의 작업을 잃지 않게 하는 규칙이다. 계약은 `src/debug/types.ts`(`BRIDGE_WAIT_WHILE_BUSY`, `BRIDGE_BUSY_*`, `BridgeClientDeps.isBusy`, `BridgeClientApi.start` 주석, `HOOK_STROKE_ACTIVE_MESSAGE`, `DebugAutosave`), `src/app/types.ts`(`FileActionDeps.interactive`, `AutosaveHandle.saveNow`), `src/mcp/types.ts`(`TargetSwitchOptions`, `TARGET_TRANSFER_DIRTY_MESSAGE`, `McpToolKit`)다.

**1. 사람 획 대기(N7)**

브리지 클라이언트는 `isBusy()`(= `canvasInput.isBusy()`: 캔버스를 누른 채 획·도형·선택·이동 중이거나 화면을 끄는 중)가 true인 동안 쓰기 요청을 탭 안 줄(FIFO)에 둔다.

| 메서드 | 사람이 누르는 동안 |
| --- | --- |
| `run`, `stroke`, `drawPixelMap`, `loadPalette`, `loadProject`, `saveProject`, `savePalette`, `exportPng`, `exportSheet` | 줄에서 기다린다. 손을 떼면 다음 확인(50ms 간격)에서 받은 순서대로 실행한다. 받은 지 8초가 지나면 훅을 부르지 않고 `BRIDGE_BUSY_MESSAGE`로 답한다 |
| `summary`, `getPixel`, `getCompositePixel`, `celHash`, `celCopy`, `alphaStats`, `colorCounts`, `readPixelMap`, `previewImage` | 줄이 비었거나 줄 맨 앞이면 바로 실행한다. 앞에 기다리는 쓰기 요청이 있으면 그 뒤에 선다(받은 순서를 지켜 Claude가 앞 호출의 결과를 읽게 한다) |

- 저장·내보내기도 기다리는 이유: 획 도중 셀에는 그리다 만 화소가 들어 있다. 이때 저장하면 사람이 끝내지 않은 획이 파일에 들어가고 `markSaved`가 그 상태를 저장됨으로 표시한다.
- 8초인 이유: 서버의 요청 제한 시간(`BRIDGE_REQUEST_TIMEOUT_MS`, 10초)보다 먼저 원인이 정확한 오류를 보내야 Claude가 "탭이 멈췄다"는 틀린 안내를 받지 않는다. 메시지 왕복과 실행 시간으로 2초를 남겼다. 사람의 보통 획(1\~2초)은 기다려서 성공한다.
- 사람이 연 대화상자는 기다리지 않는다(D60). 대화상자는 문서를 고치는 동안 열려 있는 것이 아니라 확인을 받은 뒤 액션을 보낸다. 대화상자가 열린 동안 Claude가 문서를 바꿔도 사람의 작업이 사라지지 않는다. 대화상자가 보여 주는 크기·프레임 수가 열 때 값이라는 점은 명세 9절에 적었다.
- 훅의 활성 트랜잭션 거부(8-2절)는 대기를 거치지 않고 훅을 직접 부른 경우(브라우저 자동화가 포인터를 누른 채 훅을 부름)의 마지막 안전장치다. 대기가 정상이면 실시간 MCP 요청이 이 거부에 걸리지 않는다.

**2. 자동화 파일 액션(N8)**

| 액션 | interactive: false(훅·MCP) | interactive: true(화면) |
| --- | --- | --- |
| `autosave.restore` 기록 없음 | ok false, 오류 알림, 배너 숨김 | 오류 대화상자, 배너 숨김 |
| `autosave.restore` 깨진 기록 | ok false, 오류 알림, 배너·기록 그대로 | 오류 대화상자, 배너·기록 그대로 |
| `autosave.restore` 정상 | 문서 교체, dirty, 배너 숨김 | 같음 |
| `autosave.discard` | 기록 지움, 배너 숨김 | 같음 |
| `file.save`, `palette.export` | 내려받기(실패하면 알림) | 내려받기(실패하면 대화상자) |
| `file.new`, `file.open`, `file.exportPng`, `file.exportSheet`, `palette.import` | 아무것도 하지 않고 `FILE_ACTION_NEEDS_DIALOG_MESSAGE` | 대화상자·파일 선택 창 |

훅의 `run`은 이 다섯 액션을 이미 `DEBUG_RUN_BLOCKED_TYPES`로 막으므로, 마지막 행은 디스패처를 직접 쓰는 다른 자동화 경로를 위한 규칙이다.

**3. 자동 저장 배너 상태**

- `main.ts`가 배너를 보일 때 `{bannerVisible: true, savedAt: 기록 시각}`, 숨길 때 `DEBUG_AUTOSAVE_NONE`으로 바꾸고 훅이 `summary().autosave`로 읽는다.
- `autosave_resolve`는 실시간 대상에서 배너가 없으면 run을 부르지 않고 실패한다. 배너가 없을 때 복원하면 기록이 있어도 사람이 이미 고른 결과(버리기 뒤 새 기록)를 되돌릴 수 있기 때문이다.
- 배너를 닫으면(`hideBanner`) 자동 저장을 시작하고, dirty면 `saveNow`로 바로 쓴다. 배너가 떠 있는 동안 Claude나 사람이 한 편집이 다음 변경 전에 탭이 닫혀도 남는다(남은 계약 메모 `app-main` `main.ts:155`).

**4. 대상 옮기기 확인(N9)**

`editor_target {transfer: true}`는 모드를 바꾸기 전에 옮길 곳의 `summary().dirty`를 읽는다. dirty이고 `discard: true`가 없으면 모드를 그대로 두고 실패한다(`doc_new`·`project_open`과 같은 규칙, D50). 옮기면 `loadProject(text, {markDirty: true})`로 옮긴 문서를 저장 안 됨으로 표시해, 다음 `doc_new`가 확인 없이 지우지 않게 한다.

**5. 탭 바뀜 알림**

라우터는 앞 호출의 대상 종류와 실시간 탭 번호(`LiveTab.id`)를 기억한다. 실시간에서 실시간으로 가도 탭 번호가 바뀌면(사용자가 탭을 하나 더 열거나 새로 고침) 첫 호출 결과에 `targetSwitched`를 싣는다.

**6. 검사 자료와 확인 시점**

설계자가 만든 자료다. 실행 방법과 묶음 표는 `_workspace/qa-probes/mcp/README.md`의 "개정 6 검사" 절에 있다. 계획 항목의 `(브라우저)` 수용 기준이 `bash _workspace/qa-probes/mcp/r6-run.sh <종류> [묶음]`을 쓴다.

| 종류 | 재현 | R6-W1만으로 통과하는 묶음 | R6-W2 뒤 통과하는 묶음 |
| --- | --- | --- | --- |
| midstroke | N7(개정 5 자료 `qa-int-r5-midstroke.mjs`와 같은 조작) | humanSafe(fix-hook-v3), read·file(회귀 확인) | queued, struct |
| autosave | N8(`qa-int-r5-autosave.mjs`와 같은 조작에 깨진 기록·배너 중 작업 단계를 더함) | interactiveKept(회귀 확인), notice(fix-mcp-tool-kit, fix-hook-v3) | quiet, status, bannerWork, toolsDoc |
| transfer | N9(`qa-int-r5-transfer.mjs`와 같은 조작) | refused(fix-live-busy-transfer) | discard |

설계 때 지금 코드(계약만 바꾼 상태)로 세 종류를 실행해 회귀 확인 묶음(read, file, interactiveKept)만 통과하고 나머지가 모두 실패하는 것을 확인했다(`_workspace/tmp/mcp/r6-dry/`). 개정 5 자료 가운데 `qa-int-r5-autosave.mjs`는 고친 뒤에도 그대로 다시 실행해 판정한다(`fix-app-main-automation` 수용 기준). `qa-int-r5-midstroke.mjs`는 버튼을 누른 채 MCP 화소가 칠해지기를 기다리므로, 고친 뒤(손을 뗄 때까지 칠하지 않음)에는 끝나지 않는다. 같은 조작을 하는 r6-midstroke로 대신한다(D70).
