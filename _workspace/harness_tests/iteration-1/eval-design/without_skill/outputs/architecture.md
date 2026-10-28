# 픽셀 에디터 아키텍처

- 문서 상태: 초안 1판 (2026-10-13)
- 함께 보는 문서: `spec.md`(요구사항), `types.ts`(모듈 계약, 구현 저장소에서는 `src/types.ts`), `plan.json`(작업 계획)

## 1. 설계 원칙

1. 서버 없는 정적 웹 앱이다. `vite build` 결과물(HTML, JS, CSS)만 배포한다.
2. 코드를 네 계층으로 나눈다. 아래 계층은 위 계층을 import하지 않는다.
   - `core`: DOM 없이 도는 순수 TypeScript. 문서 모델, 그리기 알고리즘, 명령, 실행 취소 기록
   - `state`: 편집기 상태와 리듀서, 스토어
   - `tools` · `render` · `io`: 도구 동작, 화면 그리기, 파일 입출력
   - `ui`: React 컴포넌트와 입력 처리
3. 문서(`SpriteDocument`)는 불변 데이터다. 문서를 바꾸는 방법은 `Command` 하나뿐이고, 모든 명령은 자기 자신을 되돌리는 명령(`inverse`)을 함께 만든다.
4. 그리는 동안에는 작업용 사본(`StrokeSession.scratch`)에만 쓴다. 포인터를 뗄 때 바뀐 영역을 한 번에 명령으로 기록한다. 그래서 획 하나가 실행 취소 한 단계가 된다.
5. 예상할 수 있는 실패는 `Result`로 돌려준다. throw는 프로그래밍 오류에만 쓴다.
6. 모듈 사이의 약속은 `src/types.ts` 한 파일에 둔다. 여러 구현 담당이 같은 웨이브에서 동시에 일할 때 이 파일만 보고 서로의 코드를 쓸 수 있게 한다.

## 2. 기술 선택

| 항목 | 선택 | 이유 |
| --- | --- | --- |
| 언어 | TypeScript 5, `strict: true` | 모듈 계약을 컴파일러로 검사한다. |
| 빌드 | Vite 5 | 설정이 적고 개발 서버가 빠르다. CSS Modules를 기본 지원한다. |
| UI | React 18 | 패널·대화상자 같은 폼 UI가 많다. 캔버스 그리기는 React를 거치지 않고 Canvas 2D로 직접 한다. |
| 상태 관리 | 자체 스토어 + `useSyncExternalStore` | 리듀서와 스토어가 100줄 안팎이라 외부 라이브러리가 필요 없다. 리듀서를 Node에서 바로 테스트할 수 있다. |
| 화면 그리기 | Canvas 2D | 캔버스가 최대 512×512라 한 프레임 합성 결과가 1MB다. `putImageData` 후 `drawImage`로 확대해도 NFR-01 기준을 맞출 수 있다. WebGL은 쓰지 않는다. |
| GIF 인코딩 | `gifenc` (MIT) | 작고 의존성이 없다. 팔레트를 직접 지정할 수 있어 255색 이하 그림을 손실 없이 저장한다. |
| PNG 인코딩 | 자체 구현(`CompressionStream('deflate')`) | 캔버스를 거치면 반투명 픽셀 값이 바뀔 수 있다(NFR-06). Node 20에서도 돌아 단위 테스트가 쉽다. |
| PNG 디코딩 | 브라우저 `createImageBitmap` | 모든 PNG 변형(팔레트, 16비트, 인터레이스)을 직접 구현하지 않는다. |
| 단위·컴포넌트 테스트 | Vitest, jsdom, Testing Library, fake-indexeddb | 같은 설정으로 Node 테스트와 jsdom 테스트를 함께 돌린다. |
| E2E 테스트 | Playwright | Chromium, Firefox, WebKit을 모두 돌릴 수 있다. |
| 정적 검사 | ESLint + typescript-eslint | 3.2절의 import 규칙을 `no-restricted-imports`로 강제한다. |
| 실행 환경 | Node 20 LTS 이상 | `CompressionStream`, `Blob`, `crypto.getRandomValues`를 전역에서 쓸 수 있다. |

런타임 의존성은 `react`, `react-dom`, `gifenc` 세 개다. W0-01에서 설치 시점의 안정 버전으로 고정하고 `package-lock.json`을 커밋한다.

## 3. 디렉터리 구조와 import 규칙

### 3.1 디렉터리 구조

```text
pixel-editor/
  index.html
  package.json, package-lock.json, tsconfig.json
  vite.config.ts, vitest.config.ts, playwright.config.ts, eslint.config.js
  e2e/
    helpers.ts
    fixtures/make-fixtures.ts
    s1-run-animation.spec.ts ... s5-autosave-restore.spec.ts
    tools.spec.ts
    perf.spec.ts
  src/
    main.tsx
    types.ts                    모듈 계약(설계 산출물을 그대로 복사)
    test-utils/
      builders.ts               테스트용 버퍼·문서 생성 도우미
      fake-tool-context.ts      도구 테스트용 ToolContext
    core/
      color.ts  pixel-buffer.ts  ids.ts  history.ts
      raster.ts  document.ts  composite.ts  effects.ts  palette.ts  selection.ts
      commands/pixel.ts  commands/structure.ts
    state/
      initial-state.ts  reducer.ts  store.ts
    tools/
      stroke-session.ts  brush.ts
      pencil.ts  eraser.ts  fill.ts  eyedropper.ts  shapes.ts
      select-rect.ts  move.ts  pan.ts
      registry.ts
    render/
      viewport.ts  render-plan.ts  frame-compositor.ts  renderer.ts
    io/
      base64.ts  palette-formats.ts  spritesheet.ts  project-file.ts
      png-encoder.ts  image-codec.ts  gif.ts  download.ts  autosave.ts
      export-service.ts  import-service.ts
    ui/
      App.tsx  App.module.css  theme.css  store-context.tsx
      edit-actions.ts  shortcuts.ts  useShortcuts.ts  file-actions.ts
      DialogHost.tsx  Toasts.tsx  ErrorBoundary.tsx  AutosaveGate.tsx  debug-handle.ts
      hooks/useAutosave.ts  hooks/useUnsavedGuard.ts
      controller/interaction.ts
      panels/
        MenuBar.tsx  ToolOptionsBar.tsx  Toolbar.tsx  CanvasView.tsx  StatusBar.tsx
        PreviewPanel.tsx  playback-clock.ts  PalettePanel.tsx  ColorPicker.tsx
        LayersPanel.tsx  Timeline.tsx
      dialogs/
        Dialog.tsx  NewSpriteDialog.tsx  CanvasSizeDialog.tsx  OutlineDialog.tsx
        ReplaceColorDialog.tsx  ExportDialog.tsx  ImportDialog.tsx
        RestoreDialog.tsx  ShortcutsDialog.tsx
```

테스트 파일은 대상 파일 옆에 `이름.test.ts(x)`로 둔다. 컴포넌트마다 CSS가 필요하면 `이름.module.css`를 옆에 둔다.

### 3.2 import 규칙

| 폴더 | import할 수 있는 곳 | DOM·브라우저 API |
| --- | --- | --- |
| `src/types.ts` | 없음 | 타입 참조만 |
| `core` | `types`, `core` | 쓰지 않는다 |
| `state` | `types`, `core` | 쓰지 않는다 |
| `tools` | `types`, `core` | 쓰지 않는다 |
| `render` | `types`, `core` | `renderer.ts`만 쓴다 |
| `io` | `types`, `core`, `io` | `png-encoder.ts`, `project-file.ts`는 `CompressionStream`·`Blob`만 쓴다(Node 20에도 있다). `image-codec.ts`, `download.ts`, `autosave.ts`, `export-service.ts`, `import-service.ts`는 브라우저 API를 쓴다. |
| `ui` | 모두 | 쓴다 |
| `test-utils` | `types`, `core`, `tools` | 쓰지 않는다 |

`react`는 `ui`에서만 import한다. `eslint.config.js`에 폴더별 `no-restricted-imports`로 이 표를 그대로 적는다.

## 4. 데이터 모델

### 4.1 색과 픽셀 버퍼

- 색 하나는 `0xRRGGBBAA` 형식의 부호 없는 32비트 정수(`Rgba`)다. 만들 때 `((r << 24) | (g << 16) | (b << 8) | a) >>> 0`으로 계산한다. 알파가 0이면 RGB와 관계없이 `0`으로 정규화한다.
- 그림 한 장은 `PixelBuffer { width, height, data: Uint8ClampedArray }`다. `data`는 `ImageData.data`와 같은 RGBA 바이트 배열이고, 픽셀 (x, y)의 시작 위치는 `(y * width + x) * 4`다.
- 알파는 미리 곱하지 않은 값으로 저장한다.

`Uint32Array` 대신 바이트 배열을 쓰는 이유: `Uint32Array` 해석은 CPU 바이트 순서에 따라 달라지고, 캔버스(`ImageData`)와 PNG 인코더가 모두 RGBA 바이트 순서를 쓰기 때문이다.

### 4.2 문서 구조

```text
SpriteDocument
  width, height, name, palette
  layers: Layer[]       아래 레이어부터 위 레이어 순서
  frames: Frame[]       재생 순서, 프레임마다 durationMs
  cels: { "<layerId>:<frameId>": Cel }   그림이 있는 셀만 저장
  tags: AnimationTag[]  fromFrameId ~ toFrameId 구간
```

- 셀 버퍼는 항상 문서 크기와 같다. 셀마다 위치·크기를 따로 두지 않아 합성과 명령 코드가 단순해진다. 512×512 문서도 셀 하나가 1MB이고, 비어 있는 셀은 저장하지 않는다.
- 태그는 프레임 인덱스가 아니라 프레임 ID로 구간을 가리킨다. 프레임 순서를 바꾸거나 다른 곳의 프레임을 지워도 태그를 고칠 필요가 없다.
- 레이어와 프레임을 ID로 가리키므로, 활성 레이어(`activeLayerId`)는 레이어 순서가 바뀌어도 그대로 유지된다. 활성 프레임은 타임라인 위치가 중요해서 인덱스(`activeFrameIndex`)로 둔다.

### 4.3 문서 불변 조건

`DocumentModule.validateDocument`는 다음을 모두 검사한다. 프로젝트 파일을 읽을 때, 자동 저장본을 복구할 때, 명령 테스트에서 이 함수를 부른다.

1. `width`, `height`는 1~512 정수다.
2. 레이어는 1~32개, 프레임은 1~256개, 태그는 0~64개다.
3. 레이어 ID, 프레임 ID, 태그 ID가 각각 겹치지 않고 `:`를 포함하지 않는다.
4. 모든 셀의 키가 `celKey(cel.layerId, cel.frameId)`와 같고, 그 레이어와 프레임이 문서에 있다.
5. 모든 셀 버퍼의 크기가 문서 크기와 같고, 버퍼 길이가 `width * height * 4`이며, 비어 있지 않다.
6. 프레임 시간은 10~10000 정수다. 레이어 `opacity`는 0~1이다.
7. 태그의 `fromFrameId`, `toFrameId`가 문서에 있고, from의 인덱스가 to의 인덱스보다 크지 않다.
8. 팔레트 색은 256개 이하이고 같은 색이 두 번 나오지 않는다.

### 4.4 수정 규칙

같은 `PixelBuffer`를 여러 문서 버전이 함께 가리킨다(실행 취소 기록, 복제한 프레임). 그래서 다음 규칙을 반드시 지킨다.

1. 상태에 들어간 문서가 가리키는 버퍼는 절대 수정하지 않는다.
2. 수정은 `createBuffer` 또는 `cloneBuffer`로 방금 만든 버퍼에만 한다. 수정을 마친 버퍼를 `withCel`로 새 문서에 넣는다.
3. 바뀌지 않은 레이어 배열, 프레임 배열, 셀 객체는 새 문서에서도 같은 참조를 쓴다. 렌더러 캐시는 이 참조가 같은지로 변경 여부를 판단한다.

명령 테스트는 적용 전 버퍼의 사본을 떠 두고, 적용 뒤 원래 버퍼가 사본과 같은지 확인해 1번 규칙을 검사한다(`test-utils/builders.ts`의 `expectBuffersUnchanged`).

### 4.5 ID

`ids.ts`가 `접두사_` 뒤에 `crypto.getRandomValues`로 만든 소문자 영숫자 10자를 붙인다. 접두사는 문서 `d`, 레이어 `l`, 프레임 `f`, 태그 `t`다(예: `l_k3x9q0m2ab`). 새 ID가 필요한 명령은 apply 안에서 ID를 만들지 않고 명령을 만들 때 인자로 받는다. 그래야 다시 실행했을 때 같은 ID가 나오고, 그 뒤 기록에 있는 명령이 그 ID를 계속 가리킬 수 있다.

### 4.6 합성 규칙

보이는 레이어를 아래부터 차례로 겹친다. 레이어 불투명도를 `o`, 위 픽셀 알파를 `sa = (src.a / 255) * o`, 아래 픽셀 알파를 `da = dst.a / 255`라 할 때 다음 식으로 계산한다(source-over, 미리 곱하지 않은 알파).

```text
outA = sa + da * (1 - sa)
outC = (srcC * sa + dstC * da * (1 - sa)) / outA     (outA가 0이면 outC = 0)
저장값: round(outC), round(outA * 255)
```

어니언 스킨 이미지는 해당 프레임 합성 결과의 RGB를 색조 색과 50%씩 섞고, 알파에 `opacity × 0.5^(거리-1)`를 곱해서 만든다.

## 5. 상태 관리

### 5.1 스토어

`createStore(initial)`은 `getState`, `dispatch`, `subscribe`만 가진다. `dispatch`는 동기로 `reduce`를 부르고, 새 상태가 이전 상태와 다른 객체일 때만 구독자를 부른다. 리듀서가 실행되는 도중에 `dispatch`를 부르면 throw한다. 리듀서나 명령에서 예상하지 못한 예외가 나면 스토어가 잡아서 `console.error`로 남기고, 상태는 그대로 둔 채 '내부 오류가 났습니다. 작업 내용은 그대로입니다.' 알림만 추가한다.

### 5.2 리듀서

`reduce(state, action)`은 순수 함수다. 시각이 필요한 곳(`HistoryEntry.at`)은 리듀서가 아니라 `history.execute`가 `Date.now()`로 채우고, 테스트에서는 `vi.useFakeTimers()`로 고정한다.

| 액션 | 처리 |
| --- | --- |
| `doc/execute` | `record`가 false가 아니면 `history.execute`, false면 `command.apply`만 부른다. 성공하고 noop이 아니면 `revision + 1`. 실패하면 문서는 그대로 두고 오류 알림을 추가한다. |
| `doc/load` | 문서를 바꾸고 기록, 선택 영역, 재생 상태를 비운다. 활성 레이어는 맨 위 레이어, 활성 프레임은 0, `revision`과 `savedRevision`은 0이다. `source`가 `'autosave'`면 `savedRevision`을 -1로 두어 저장하지 않은 상태로 표시한다. |
| `history/undo`, `history/redo` | 되돌릴 것이 없으면 상태를 그대로 돌려준다. |
| 나머지 | 해당 필드를 바꾼다. 값 범위는 리듀서가 맞춘다(예: 브러시 크기 1~8, zoom은 `ZOOM_LEVELS` 중 가장 가까운 값). |

문서가 바뀐 뒤에는 `normalize(state)`로 불변 조건을 맞춘다.

- `activeLayerId`가 사라졌으면 지워진 위치의 레이어(없으면 맨 위 레이어)를 활성으로 한다.
- `activeFrameIndex`를 `0 ~ frames.length - 1`로 자른다.
- 선택 영역을 캔버스 범위로 자르고, 남는 곳이 없으면 선택을 푼다.
- `playback.tagId`가 가리키는 태그가 사라졌으면 `null`로 둔다.
- 알림은 최근 3개만 남긴다.

### 5.3 명령과 실행 취소 기록

```text
command.apply(doc) -> Result<{ doc: 새 문서, inverse: 되돌리는 명령, byteSize, noop }>

execute: 명령 적용 -> past에 { label, undo: inverse, redo: command } 추가, future 비우기
undo:    entry.undo 적용 -> 결과 문서, entry를 future로 옮김(undo 자리는 새 inverse로 교체)
redo:    entry.redo 적용 -> 결과 문서, entry를 past로 옮김(undo 자리는 새 inverse로 교체)
```

예: `pixelPatch({ target, rect, before, after })`의 apply는 해당 셀 사본의 `rect` 영역에 `after`를 쓰고, inverse로 `pixelPatch({ target, rect, before: after, after: before })`를 돌려준다. `before`와 `after`가 같으면 noop이다.

- 레이어를 지우는 명령은 지운 레이어와 그 레이어의 셀 전부를 inverse 안에 보관한다. 캔버스를 줄이는 명령은 잘려 나간 셀 원본을 inverse 안에 보관한다.
- `batch`는 명령을 차례로 적용하다가 하나라도 실패하면 처음 문서를 그대로 두고 오류를 돌려준다. inverse는 각 inverse를 거꾸로 모은 `batch`다.
- 기록 한도: 최대 200단계, `byteSize` 합 64MB. 넘으면 가장 오래된 항목부터 버린다. 방금 넣은 항목 하나는 64MB를 넘어도 남긴다.
- 레이어 보이기·잠금은 `doc/execute`의 `record: false`로 실행해 기록에 남기지 않는다. 다른 명령의 apply와 inverse는 자기가 바꾸는 필드만 건드려야 한다. 그래야 기록 밖 변경과 섞여도 실행 취소 결과가 맞다.

### 5.4 React 연결

`store-context.tsx`가 `EditorStoreProvider`, `useEditorStore`, `useEditorSelector`, `useDispatch`를 export한다. `useEditorSelector`는 `useSyncExternalStore`로 만들고, 선택한 값이 `isEqual`(기본 `Object.is`)로 같으면 다시 그리지 않는다. 셀렉터 안에서 새 객체나 배열을 만들어 돌려주지 않는다. 여러 값이 필요하면 셀렉터를 여러 번 부르거나 `isEqual`에 얕은 비교 함수를 넘긴다.

## 6. 입력 처리와 그리기 순서

### 6.1 InteractionController

`ui/controller/interaction.ts`가 캔버스의 포인터·휠·키 입력을 받아 도구에 넘긴다.

- `pointerdown`에서 `setPointerCapture`를 걸고, `pointermove`에서는 `getCoalescedEvents()`로 빠진 점을 모두 받는다.
- 화면 좌표를 `viewport.screenToSprite`로 바꿔 `ToolPointerEvent`를 만든다.
- 왼쪽 버튼은 `primary`, 오른쪽 버튼은 `secondary`다. 가운데 버튼은 누르는 동안 화면 이동 도구로 바꾼다. 캔버스에서 `contextmenu`를 막는다.
- `Space`를 누르는 동안 화면 이동 도구, 그리기 도구에서 `Alt`를 누르는 동안 스포이트로 바꾼다. 키를 떼면 직전 도구로 돌아간다. 획을 그리는 중에는 바꾸지 않는다.
- 휠은 `viewport.zoomAt`으로 커서 위치 기준 확대·축소한다.
- `Esc`, `pointercancel`, 창 포커스 잃음, 그리는 중 도구 전환이 일어나면 `tool.onCancel`을 부른다.
- 누르지 않은 포인터 이동은 `tool.onHover`로 보내고 `pointer/hover`를 dispatch한다.
- `ToolContext.beginStroke()`는 활성 레이어가 잠겼거나 숨겨져 있으면 알림을 띄우고 `null`을 돌려준다.
- `commitStroke`는 `session.finish()` 결과가 있으면 `pixelPatch` 명령을 만들어 `doc/execute`로 실행한다.

### 6.2 연필 획 하나의 처리 순서

```mermaid
sequenceDiagram
  participant U as 사용자
  participant C as InteractionController
  participant T as 연필 도구
  participant S as StrokeSession
  participant R as Renderer
  participant St as Store
  U->>C: pointerdown (화면 좌표)
  C->>T: onPointerDown(ctx, 스프라이트 좌표)
  T->>C: ctx.beginStroke()
  C->>S: createStrokeSession(활성 셀, 원본 버퍼)
  T->>S: plot(브러시·대칭을 적용한 점, 주 색)
  T->>C: ctx.requestRender()
  C->>R: render({ state, stroke: S })
  U->>C: pointermove (여러 번)
  C->>T: onPointerMove
  T->>S: plot(직선 보간한 점)
  U->>C: pointerup
  C->>T: onPointerUp
  T->>C: ctx.commitStroke(S, '연필')
  C->>S: finish() -> PixelPatch
  C->>St: dispatch(doc/execute, pixelPatch 명령)
  St-->>R: 구독자 호출 -> 다음 애니메이션 프레임에 render
```

### 6.3 도구별 동작

| 도구 | 누를 때 | 끄는 동안 | 뗄 때 | 기록 이름 |
| --- | --- | --- | --- | --- |
| 연필 | 세션 열기, 점 찍기 | 이전 점과 직선으로 잇기 | 기록 | 연필 |
| 지우개 | 연필과 같고 색은 투명 | 같음 | 기록 | 지우개 |
| 채우기 | 세션 열기, `floodFill` 결과 칠하기, 대칭 위치에서도 채우기 | 없음 | 기록 | 채우기 |
| 스포이트 | 색 고르기 | 계속 고르기 | 없음 | 기록 없음 |
| 직선·사각형·타원 | 세션 열기, 시작점 저장 | `resetToOriginal` 후 도형 다시 그리기 | 기록 | 직선 / 사각형 / 타원 |
| 사각 선택 | 시작점 저장 | `selection-draft` 표시 | `selection/set` (끌지 않았으면 선택 해제) | 기록 없음 |
| 이동 | 세션 열기, 대상 영역 복사 | `resetToOriginal` 후 원래 자리 비우고 옮긴 자리에 `opaque-only`로 쓰기 | 기록, 선택 영역도 옮기기 | 이동 |
| 화면 이동 | 시작 pan 저장 | `view/update`로 pan 바꾸기 | 없음 | 기록 없음 |

점을 찍기 전에 다음 순서로 점을 만든다: 경로 점 → 픽셀 퍼펙트(브러시 1일 때만) → 브러시 크기만큼 넓히기 → 대칭 복제 → 캔버스 밖 점 버리기.

픽셀 퍼펙트가 켜져 있으면 연필은 획 전체 경로를 들고 있다가, 포인터가 움직일 때마다 `resetToOriginal()`로 되돌린 뒤 걸러 낸 전체 경로를 다시 찍는다. 512×512에서 버퍼 복사 한 번은 1MB이고, 획 하나의 점은 보통 수천 개 이하라 매 이동마다 다시 찍어도 NFR-01 기준 안에 든다. 픽셀 퍼펙트가 꺼져 있으면 새로 생긴 점만 찍는다.

### 6.4 선택 영역과 이동

MVP는 사각 선택만 지원한다. 선택 영역의 픽셀을 셀에서 분리해 따로 보관하는 상태(Aseprite 등에서 floating selection이라 부르는 상태)는 두지 않는다. 이동 도구로 한 번 끌 때마다 결과를 셀에 바로 기록한다. 그래서 옮긴 픽셀이 다른 그림 위에 놓이면, 다음 끌기에서 그 아래 그림이 원래대로 돌아오지 않는다. 대신 투명 픽셀은 아래 그림을 덮어쓰지 않고(`opaque-only`), 끌기 한 번은 실행 취소 한 번으로 되돌아간다. 분리 보관 상태는 다음 단계 기능(spec.md 3.2절의 선택 영역 회전·크기 조절)과 함께 넣는다.

## 7. 렌더링

### 7.1 그리는 순서

`render-plan.ts`의 `buildRenderPlan(scene)`이 다음 순서의 `RenderOp` 목록을 만든다. 이 함수는 DOM을 쓰지 않으므로 Node에서 테스트한다.

1. `clear`: UI 배경색
2. `checkerboard`: 스프라이트가 차지하는 화면 영역, 칸 8px
3. `image`: 어니언 스킨 이미지(먼 프레임부터)
4. `image`: 현재 프레임 합성 결과
5. `grid`: 픽셀 격자(zoom 8 이상이고 켜져 있을 때)
6. `grid`: 타일 격자(켜져 있을 때)
7. `fill-rects`: 대칭 기준선(1px 너비 사각형)
8. `rect-outline`: 선택 영역(점선)
9. `fill-rects` 또는 `rect-outline`: 도구 오버레이(브러시 커서, 끄는 중인 선택 사각형)

`renderer.ts`는 이 목록을 Canvas 2D 호출로 옮긴다. `image`는 `PixelBuffer`를 스프라이트 크기의 보조 캔버스에 `putImageData`로 올린 뒤 `imageSmoothingEnabled = false`로 확대해 그린다. 보조 캔버스는 `WeakMap<PixelBuffer, HTMLCanvasElement>`로 재사용한다. 캔버스 실제 해상도는 CSS 크기 × `devicePixelRatio`이고, pan 값은 항상 정수라서 픽셀 경계가 흐려지지 않는다.

### 7.2 합성 캐시

`frame-compositor.ts`의 `FrameCompositor`가 현재 프레임 합성 결과를 캐시한다.

- 캐시 키: `doc.layers` 참조, `doc.cels` 참조, `activeFrameIndex`. 셋 다 같으면 이전 결과를 그대로 쓴다.
- 획을 그리는 중에는 활성 레이어 아래 레이어들의 합성 결과와 위 레이어들의 합성 결과를 따로 캐시한다. 포인터가 움직일 때마다 `아래 결과 + scratch(레이어 불투명도 적용) + 위 결과` 세 장만 섞는다. 레이어가 32개여도 획 하나 동안 섞는 양은 버퍼 세 장 분량이다.
- 미리보기 패널과 타임라인 미리보기 그림은 각자 별도 캐시(`WeakMap`, 키는 `doc.cels`와 프레임 인덱스)를 쓴다.

### 7.3 그리기 시점

`CanvasView`는 스토어를 구독하고, 상태가 바뀌거나 컨트롤러가 `requestRender`를 부르면 `requestAnimationFrame` 한 번을 예약한다. 같은 애니메이션 프레임 안에서 여러 번 요청해도 한 번만 그린다. 캔버스 영역 크기는 `ResizeObserver`로 감지해 `view/update { viewportSize }`로 상태에 넣는다.

### 7.4 미리보기와 재생

`PreviewPanel`은 자기 캔버스에 현재 프레임 또는 재생 중인 프레임을 그린다. 재생할 프레임 순서와 시간 계산은 `playback-clock.ts`의 순수 함수가 맡는다. `requestAnimationFrame`으로 경과 시간을 더해 가다가 현재 프레임 시간을 넘으면 다음 프레임으로 넘어간다. 태그 방향(정방향, 역방향, 왕복)은 `DocumentModule.tagFrameIndices`가 펼친 순서를 따른다. 재생해도 편집 중인 프레임(`activeFrameIndex`)은 바뀌지 않는다.

## 8. 파일 형식과 입출력

### 8.1 프로젝트 파일 (`.pixel.json`)

```json
{
  "format": "pixel-editor-project",
  "formatVersion": 1,
  "app": { "name": "pixel-editor", "version": "0.1.0" },
  "document": {
    "id": "d_a1b2c3d4e5",
    "name": "runner",
    "width": 32,
    "height": 32,
    "palette": { "name": "참고 게임 24색", "colors": ["#091a20ff", "#172a2dff"] },
    "layers": [{ "id": "l_k3x9q0m2ab", "name": "레이어 1", "visible": true, "locked": false, "opacity": 1 }],
    "frames": [{ "id": "f_p0o9i8u7y6", "durationMs": 100 }],
    "tags": [{ "id": "t_z1x2c3v4b5", "name": "run", "fromFrameId": "f_p0o9i8u7y6", "toFrameId": "f_p0o9i8u7y6", "direction": "forward", "color": "#20fcf4ff" }],
    "createdAt": "2026-10-13T03:00:00.000Z",
    "updatedAt": "2026-10-13T03:10:00.000Z"
  },
  "cels": [
    { "layerId": "l_k3x9q0m2ab", "frameId": "f_p0o9i8u7y6", "encoding": "rgba8-deflate-base64", "data": "eJzt..." }
  ]
}
```

- 저장할 때 셀 바이트를 `CompressionStream('deflate')`로 압축한 뒤 base64로 바꾼다. 읽을 때는 압축하지 않은 `rgba8-base64`도 받는다.
- 읽는 순서: JSON 파싱 → `format` 확인 → `formatVersion`이 1보다 크면 `version-mismatch` → 셀 해제 → 길이 확인 → `validateDocument`. 어느 단계에서든 실패하면 `Result` 오류를 돌려주고 현재 문서는 건드리지 않는다.
- 파일이 100MB를 넘으면 읽지 않는다.

### 8.2 스프라이트 시트 JSON

Aseprite 'JSON Array' 형식과 같은 필드를 쓴다. 게임 엔진용 가져오기 도구가 이 구조를 읽는다.

```json
{
  "frames": [
    {
      "filename": "runner 0.png",
      "frame": { "x": 0, "y": 0, "w": 64, "h": 64 },
      "rotated": false,
      "trimmed": false,
      "spriteSourceSize": { "x": 0, "y": 0, "w": 64, "h": 64 },
      "sourceSize": { "w": 64, "h": 64 },
      "duration": 100
    }
  ],
  "meta": {
    "app": "pixel-editor",
    "version": "0.1.0",
    "image": "runner.png",
    "format": "RGBA8888",
    "size": { "w": 256, "h": 64 },
    "scale": "2",
    "frameTags": [{ "name": "run", "from": 0, "to": 3, "direction": "forward" }]
  }
}
```

- `frame`과 `sourceSize`는 배율을 적용한 크기다. 칸 사이 간격은 칸과 칸 사이에만 두고 이미지 가장자리에는 두지 않는다.
- 태그 하나만 내보내면 그 태그 구간의 프레임만 넣고, `frameTags`의 from·to는 내보낸 프레임 목록 기준 인덱스로 다시 계산한다. 구간이 내보낸 범위와 겹치지 않는 태그는 뺀다.

### 8.3 PNG와 GIF

- PNG 인코딩(`png-encoder.ts`): 시그니처, IHDR(8비트 RGBA, 색 형식 6), IDAT(각 줄 앞에 필터 0을 붙인 바이트를 `deflate`로 압축), IEND를 쓴다. 각 청크에 CRC32를 붙인다. 배율은 `scaleNearest`로 먼저 키운다.
- PNG 디코딩(`image-codec.ts`): `createImageBitmap(file, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })` 결과를 보조 캔버스에 그려 `getImageData`로 읽는다. 반투명 픽셀은 브라우저 내부 처리 때문에 채널 값이 ±1 달라질 수 있다. 완전 불투명·완전 투명 픽셀은 정확하다.
- GIF(`gif.ts`, gifenc 사용): 모든 프레임의 색을 모아 255색 이하면 그 색으로 전역 팔레트를 만들고 0번을 투명색으로 쓴다. 255색을 넘으면 gifenc의 `quantize`로 줄이고 경고를 돌려준다. 반투명 픽셀은 `matte` 색과 합성해 불투명으로 만든다. 지연 시간은 `max(2, round(ms / 10))` 센티초다. 반복이면 NETSCAPE2.0 확장을 넣는다.

### 8.4 팔레트 파일

| 형식 | 예 |
| --- | --- |
| `.gpl` | 첫 줄 `GIMP Palette`, `Name: 이름`, `#` 주석 줄, `R G B 색이름` 줄 |
| `.hex` | 줄마다 `rrggbb`(앞의 `#`은 있어도 된다) |
| `.pal` | `JASC-PAL`, `0100`, 색 개수, `R G B` 줄 |

읽을 때 알파는 255로 둔다. 같은 색은 한 번만 넣는다. 256색을 넘으면 앞의 256색만 쓰고 알린다.

### 8.5 자동 저장

- IndexedDB 데이터베이스 `pixel-editor`, 객체 저장소 `autosave`, 키 `current` 하나에 `{ savedAt, doc }`를 저장한다. 버퍼는 구조화 복제로 그대로 들어가므로 base64 변환을 하지 않는다.
- `useAutosave`가 `revision` 변화를 구독해 마지막 변경 3초 뒤에 저장한다. `visibilitychange`로 탭이 숨겨질 때도 바로 저장한다.
- 앱이 시작될 때 `AutosaveGate`가 `loadLatest`를 부르고, 저장본이 있으면 `RestoreDialog`를 띄운다.
- `QuotaExceededError`는 `quota-exceeded`로 바꿔 알림을 한 번만 띄운다.

### 8.6 내려받기

`download.ts`가 `URL.createObjectURL`로 만든 주소를 `<a download>`에 넣어 클릭하고, 1초 뒤 `revokeObjectURL`을 부른다. 파일 이름에서 `/ \ : * ? " < > |`와 제어 문자는 `_`로 바꾸고, 이름이 비면 `sprite`를 쓴다.

## 9. 오류 처리

| 상황 | 처리 | 사용자에게 보이는 문장 예 |
| --- | --- | --- |
| 잠긴 레이어에 그리기 | `beginStroke`가 null, 알림 | 잠긴 레이어에는 그릴 수 없습니다. |
| 마지막 레이어 지우기 | 명령이 `invalid-argument` | 레이어는 하나 이상 있어야 합니다. |
| 손상된 프로젝트 파일 | `parse-error`, 현재 문서 유지 | 프로젝트 파일을 읽지 못했습니다. (셀 3개 중 2번째의 데이터 길이가 맞지 않습니다) |
| 새 버전 파일 | `version-mismatch` | 이 파일은 더 새로운 버전에서 저장했습니다. |
| 너무 큰 내보내기 | `limit-exceeded` | 이미지가 너무 큽니다(최대 4096×4096). |
| 저장 공간 부족 | `quota-exceeded`, 한 번만 알림 | 브라우저 저장 공간이 부족해 자동 저장을 하지 못했습니다. |
| 예상하지 못한 예외 | 스토어가 잡고 상태 유지 | 내부 오류가 났습니다. 작업 내용은 그대로입니다. |
| 패널 렌더링 오류 | 패널마다 `ErrorBoundary` | 이 패널을 표시하지 못했습니다. (다시 시도 버튼) |

`AppError.message`는 화면에 그대로 보여 줄 한국어 문장이다. 원인 정보는 `detail`에 넣고 화면에는 보여 주지 않는다.

## 10. 병렬 구현 규칙

### 10.1 파일 소유

- `plan.json`의 각 작업 항목은 `files`에 적힌 파일만 만들거나 고친다. 같은 웨이브 안에서 두 항목이 같은 파일을 가지지 않는다.
- 앞 웨이브 항목이 만든 파일을 뒤 웨이브 항목이 넘겨받을 수 있다. 이 경우 뒤 항목의 `files`에 그 파일이 있다(예: W1-06이 만든 패널 임시 파일을 W4·W5 항목이 실제 구현으로 바꾼다).
- 다른 항목의 파일에 버그가 있으면 직접 고치지 않고 작업 보고에 적는다. 웨이브 담당(리드)이 웨이브 사이에 해당 항목 담당에게 넘긴다.

### 10.2 계약 변경 절차

1. 웨이브가 진행되는 동안에는 아무도 `src/types.ts`를 고치지 않는다.
2. 계약을 바꿔야 하면 구현 담당은 자기 파일 안에 임시 로컬 타입을 두고 작업을 마친 뒤, 작업 보고에 '계약 변경 요청'(바꿀 타입, 이유, 영향받는 모듈)을 적는다.
3. 리드가 웨이브 사이에 `src/types.ts`를 고치고, `npm run typecheck`로 영향받은 파일을 찾아 해당 항목 담당에게 수정을 맡긴다.
4. 설계 산출물 `types.ts`도 같은 내용으로 고친다.

### 10.3 임시 파일

W1-06은 `App.tsx`가 import하는 패널 9개를 빈 컴포넌트(`export function Toolbar() { return <div data-region="toolbar" /> }` 형태)로 만든다. 그래서 W1 이후 어느 시점에도 앱이 빌드된다. 실제 구현 항목은 이 파일을 통째로 바꾼다. export 이름과 props(없음)는 바꾸지 않는다.

### 10.4 작업 완료 조건

모든 항목에 공통으로 적용한다.

1. `npm run typecheck`, `npm run lint`가 통과한다.
2. 항목의 테스트 파일이 모두 통과한다(`npx vitest run <파일>`).
3. 모듈 파일이면 테스트에 계약 검사 한 줄이 있다(11.2절).
4. 항목의 수용 기준을 모두 만족한다.
5. `files`에 없는 파일을 바꾸지 않았다.

### 10.5 웨이브 종료 조건

웨이브 안의 모든 항목을 합친 뒤 `npm run typecheck && npm run lint && npm test && npm run build`가 통과해야 다음 웨이브를 시작한다. W6부터는 `npm run test:e2e`도 통과해야 한다.

## 11. 테스트 전략

### 11.1 테스트 종류

| 종류 | 도구와 환경 | 대상 |
| --- | --- | --- |
| 단위 | Vitest, Node 환경 | `core`, `state`, `tools`, `render/render-plan.ts`, `render/frame-compositor.ts`, `io` 중 순수 모듈 |
| 컴포넌트 | Vitest, jsdom(파일 첫 줄 `// @vitest-environment jsdom`), Testing Library | `ui` 패널, 대화상자, 훅, 컨트롤러 |
| 브라우저 저장소 | Vitest, fake-indexeddb | `io/autosave.ts` |
| E2E | Playwright, Chromium(매 커밋), Firefox·WebKit(하루 한 번) | spec.md 시나리오 S1~S5, 도구 동작 |
| 성능 | Playwright + 디버그 연결, Vitest bench | NFR-01 |

### 11.2 계약 검사

모듈 테스트 파일 맨 위에 다음처럼 계약 검사를 넣는다. 함수 이름이나 시그니처가 `types.ts`와 다르면 `typecheck`에서 실패한다.

```ts
import * as color from './color';
import type { ColorModule } from '../types';
const contract: ColorModule = color;
```

한 계약이 여러 파일에 걸치면 객체를 만들어 검사한다. 예: `const contract: RenderModule = { buildRenderPlan, createFrameCompositor, createRenderer };`

### 11.3 테스트 도우미

`test-utils/builders.ts`(W0-01)는 다음을 제공한다.

```ts
const buf = bufferFromRows(
  [
    '..#..',
    '.#.#.',
    '..#..',
  ],
  { '.': TRANSPARENT, '#': 0x000000ff },
);
rowsFromBuffer(buf, { '.': TRANSPARENT, '#': 0x000000ff }); // 같은 문자열 배열
makeTestDocument({ width: 8, height: 8, layers: 2, frames: 3 }); // core를 쓰지 않고 타입만으로 만든 문서
expectBuffersUnchanged(buffers, () => { /* 명령 실행 */ });
```

`test-utils/fake-tool-context.ts`(W3-04)는 `createFakeToolContext(state)`를 제공한다. 실제 `StrokeSession`을 쓰고, 커밋한 패치를 내부 문서에 적용하며, dispatch한 액션과 오버레이를 배열로 기록한다.

### 11.4 E2E 테스트 연결

- 개발·테스트 빌드에서만 `window.__PIXEL_EDITOR__`(`DebugHandle`)를 붙인다. 운영 빌드에서는 `import.meta.env.PROD` 분기로 코드를 빼서 번들에 남지 않게 한다.
- E2E는 마우스로 캔버스를 조작하고, 결과 픽셀은 `celPixelHex`, `compositePixelHex`로 확인한다.
- 내려받은 파일은 Playwright `download` 이벤트로 받아 Node 쪽에서 PNG 헤더와 픽셀을 검사한다.
- 요소는 `types.ts`의 `TEST_IDS` 값으로 찾는다. `layerRow(i)`, `layerVisible(i)`, `layerLock(i)`의 `i`는 화면 순서가 아니라 `doc.layers` 인덱스(0이 맨 아래)다. `frameCell(i)`의 `i`는 프레임 인덱스다.

### 11.5 커버리지 목표

`core`와 `io`의 순수 모듈은 구문 커버리지 90% 이상, 전체는 80% 이상이다.

## 12. 성능 설계

| 기준(spec.md NFR-01) | 설계에서 맞추는 방법 |
| --- | --- |
| 획 반응 p95 16ms | 활성 레이어 위·아래 합성 결과 캐시(7.2절), 애니메이션 프레임당 한 번만 그리기(7.3절), 새 점만 찍기 |
| 큰 캔버스 획 p95 33ms | 512×512에서 섞는 버퍼를 세 장으로 제한, 보조 캔버스 재사용 |
| 실행 취소 50ms | 픽셀 명령은 바뀐 사각형 영역만 보관하고 되돌릴 때 그 영역만 복사 |
| 프로젝트 열기 1초 | 셀 압축 해제를 `Promise.all`로 함께 진행, 검증은 한 번만 |
| 시트 내보내기 2초 | 프레임 합성은 프레임마다 한 번, 확대는 행 단위 복사 |

W7-02가 실제 수치를 재고, 기준을 넘으면 원인 모듈을 적어 해당 항목에 수정 작업을 추가한다.

## 13. 보안과 개인정보

- 네트워크 요청을 하지 않는다. `index.html`에 `Content-Security-Policy`로 `default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'`을 건다.
- 가져오는 파일은 모두 크기 한도(프로젝트 100MB, 이미지 한 변 8192px)를 먼저 확인하고, 구조를 검증한 뒤에 문서로 만든다.
- `eval`, `new Function`, `innerHTML`을 쓰지 않는다. 문서 이름과 레이어 이름은 React 텍스트로만 출력한다.

## 14. 다음 단계 기능을 넣을 위치

| 기능 | 바꿀 곳 |
| --- | --- |
| 인덱스 색 모드 | `Cel`에 색 번호 버퍼 종류 추가, `CelEncoding`에 새 값, 합성 전에 팔레트로 색 변환 |
| 타일맵 | `Layer`에 `kind: 'tilemap'` 추가, 타일셋 저장소, 렌더러에 타일 그리기 |
| 연결된 셀 | 셀이 이미 버퍼를 공유할 수 있으므로 `Cel`에 `linkedTo` 표시만 추가 |
| 선택 영역 분리 보관 | `SelectionState`에 `floating` 필드 추가, 이동 도구가 끌기마다 기록하지 않고 확정 때 기록 |
| 같은 파일에 덮어쓰기 저장 | `download.ts` 옆에 File System Access API 경로 추가, `edit-actions.saveProject`에서 선택 |
