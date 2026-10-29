# plan.json 형식

`_workspace/01_architect_plan.json`은 설계자와 구현 워크플로 사이의 약속이다. 오케스트레이터의 `pending-waves.mjs`가 이 파일을 읽어 워크플로 `args`를 만들고, 워크플로는 웨이브 순서대로 항목을 구현한다. 필드 이름을 바꾸면 스크립트와 워크플로가 항목을 찾지 못한다.

## 전체 구조

```json
{
  "plan_revision": 1,
  "title": "픽셀 에디터 MVP",
  "stack": {
    "language": "TypeScript",
    "bundler": "Vite",
    "test": "Vitest",
    "ui": "vanilla DOM",
    "dependencies": ["fast-png", "gifenc"]
  },
  "docs": {
    "spec": "_workspace/01_architect_spec.md",
    "architecture": "_workspace/01_architect_architecture.md"
  },
  "contracts": ["src/core/types.ts"],
  "features": [
    { "id": "F-outline", "title": "외곽선 생성", "priority": "MVP", "items": ["core-outline", "ui-effects-panel"] }
  ],
  "waves": [
    {
      "id": "W1",
      "title": "core 모델과 알고리즘",
      "items": [
        {
          "id": "core-outline",
          "title": "외곽선·색 교체 알고리즘",
          "module": "core",
          "owns": ["src/core/outline.ts", "src/core/outline.test.ts"],
          "reads": ["src/core/types.ts", "src/core/buffer.ts"],
          "depends_on": [],
          "spec": "OutlineOptions(계약 파일)를 받아 셀 버퍼에 바깥쪽·안쪽 외곽선을 적용하고 변경 사각형과 잘린 화소 수를 반환한다. 판정은 스냅샷 기준.",
          "acceptance": [
            "3x3 가운데 불투명 화소에 바깥쪽 4이웃 외곽선을 적용하면 상하좌우 4화소만 외곽선 색이 된다",
            "같은 입력에 8이웃을 적용하면 주변 8화소가 칠해진다",
            "두 번 연속 적용하면 두 번째 외곽선은 첫 번째 외곽선 바깥에만 생긴다",
            "캔버스 가장자리에 닿은 실루엣에 바깥쪽 외곽선을 적용하면 clipped 값이 잘린 화소 수와 같다"
          ],
          "tests": ["src/core/outline.test.ts"]
        }
      ]
    }
  ]
}
```

## 필드 규칙

| 필드 | 필수 | 규칙 |
| --- | --- | --- |
| `plan_revision` | 예 | 1부터 시작하는 정수. 개정할 때마다 1 올린다 |
| `contracts` | 예 | 계약 파일 경로 목록. 어떤 항목의 `owns`에도 들어가면 안 된다 |
| `features` | 예 | 명세의 기능 목록. `priority`는 `MVP`, `next`, `later` 중 하나. `MVP` 기능은 `items`가 1개 이상이어야 하고, 적힌 항목 ID가 계획 안에 있어야 한다 |
| `waves[].id` | 예 | 계획 전체에서 고유. 실행 순서는 배열 순서다 |
| `items[].id` | 예 | 계획 전체에서 고유. 영문 소문자, 숫자, `-`만 쓴다. 워크플로 로그와 빌드 상태 기록의 키로 쓰인다 |
| `items[].module` | 예 | `core`, `tools`, `render`, `io`, `ui`, `debug`, `app`, `mcp` 중 하나 |
| `items[].owns` | 예 | 이 항목이 만들거나 고칠 파일. 프로젝트 루트 기준 상대 경로. 같은 웨이브의 다른 항목과 겹치면 안 된다 |
| `items[].reads` | 아니요 | 읽기만 하는 파일. 구현 담당이 먼저 읽을 목록이다. 같은 웨이브 다른 항목의 `owns` 파일은 넣을 수 없다(동시에 만들어지는 중이라 읽을 수 없다). 앞 웨이브 항목의 파일이면 그 항목을 `depends_on`에 넣는다 |
| `items[].depends_on` | 예 | 먼저 통과해야 하는 항목 ID. 반드시 앞 웨이브의 항목이어야 한다 |
| `items[].spec` | 예 | 무엇을 만드는지. 계약 파일의 타입 이름을 적어 어느 약속을 구현하는지 밝힌다 |
| `items[].acceptance` | 예 | 1개 이상. 참·거짓을 가릴 수 있는 문장. 앱 조립 뒤 브라우저에서만 확인할 수 있는 기준은 `(브라우저)`로 시작한다 |
| `items[].tests` | 조건부 | `core`, `io`, `tools` 모듈은 1개 이상. 모든 경로가 `owns`에 있어야 하고 `.test.ts`로 끝나야 한다 |

## 검사

```bash
node .claude/skills/editor-design/scripts/validate-plan.mjs _workspace/01_architect_plan.json
```

오류가 있으면 0이 아닌 값으로 끝나고 오류 목록을 출력한다. 경고(예: 소유 파일 7개 이상, 웨이브당 항목 7개 이상, 출처를 알 수 없는 `reads` 경로, `depends_on`에 빠진 의존 항목)는 종료 코드에 영향을 주지 않는다.
