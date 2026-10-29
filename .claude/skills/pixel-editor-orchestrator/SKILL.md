---
name: pixel-editor-orchestrator
description: "게임 제작용 픽셀(도트) 에디터를 설계·구현·검증하는 에이전트 팀을 조율한다. '픽셀 에디터 만들어줘', '도트 에디터 개발', '스프라이트 에디터 빌드 시작', '에디터 구현 이어서 해줘' 같은 첫 실행 요청과, 레이어·애니메이션·외곽선·잔상·색 교체·스프라이트 시트·GIF 같은 에디터 기능 추가·변경, Claude Code가 에디터를 조작하는 MCP 서버 추가·MCP 도구 추가·변경·MCP 검토, 에디터 버그 수정, 특정 항목만 다시 구현, 통합 검증·UX 검토 다시 실행, 이전 결과 보완·개선·업데이트·재실행 요청에 사용한다. 에디터 없이 도트 그림 자체를 그려 달라는 요청, 이미지 생성, 게임 엔진 쪽 게임 코드 작성, 픽셀 아트 일반 질문에는 쓰지 않는다."
---

# 픽셀 에디터 오케스트레이터

## 실행 모드: 혼합

| 단계 | 실행 모드 | 선택 이유 |
| --- | --- | --- |
| 0단계 기존 작업 확인 | 메인 직접 수행 | 파일 몇 개를 읽어 시작 지점을 정하면 된다 |
| 1단계 설계 | 서브에이전트 위임(단발) | 설계자 한 명이 결과를 한 번 내면 된다. 개정이 필요하면 새로 호출해 기존 산출물을 읽게 한다 |
| 2단계 구현 | 워크플로 조율 | 작업 목록(plan.json), 검증 기준(수용 기준·스키마), 반복 조건(수정 최대 2회, 게이트 수정 1회)을 모두 코드로 정할 수 있다 |
| 3단계 통합 검증 | 서브에이전트 위임(병렬 2명, MCP 서버가 있으면 3명) | 코드 대조, 브라우저 검토, MCP 검토는 서로 독립이고 결과만 받으면 된다 |
| 4단계 결함 수정 | 서브에이전트 위임 | 결함 목록이 검증 결과에 따라 그때그때 정해진다 |
| 5단계 보고 | 메인 직접 수행 | |

이 스킬을 사용자가 불러오면 2단계의 `Workflow` 호출에 동의한 것으로 본다. 워크플로는 웨이브당 구현 담당을 최대 6명까지 동시에 실행한다. 사용자가 "빠르게", "작게"를 요청하면 1단계 프롬프트에 MVP 범위를 줄이라고 적어 항목 수를 줄인다.

## 에이전트 구성

| 에이전트 | 모델 | 스킬 | 맡는 단계 |
| --- | --- | --- | --- |
| `editor-architect` | opus | editor-design, pixel-art-domain, pixel-mcp | 1단계, 계약 변경 처리 |
| `editor-engineer` | opus | editor-build, pixel-art-domain (MCP 항목이면 pixel-mcp도 읽음) | 2단계 구현·수정, 4단계 |
| `qa-inspector` | opus | editor-qa, pixel-art-domain (MCP 항목이면 pixel-mcp도 읽음) | 2단계 검증·게이트, 3단계 통합 검증, 버그 조사 |
| `pixel-ux-reviewer` | sonnet | pixel-ux-review, pixel-mcp-review, pixel-art-domain | 3단계 UX 검토(브라우저 검토 모드·MCP 검토 모드) |

모델 선택 이유는 각 에이전트 정의 파일에 있다. 구현·검증 담당은 사전 로딩 스킬을 바꾸지 않았다. `editor-build`·`editor-qa` 스킬이 MCP 항목일 때 `pixel-mcp`를 읽으라고 안내하므로 워크플로 스크립트도 그대로 쓴다.

### 에이전트 유형이 등록되지 않았을 때

`.claude/agents/`에 정의를 만든 직후에는 그 유형이 Agent 도구의 사용 가능 목록에 없을 수 있다. 세션 도중에 등록되기도 하고 다음 세션에야 등록되기도 한다. 호출 전에 사용 가능 목록을 확인하고, 위 네 유형이 없으면 다음 대체 경로를 쓴다.

- Agent 호출: `subagent_type: "general-purpose"`, `model`은 위 표의 모델, 프롬프트 첫머리에 "먼저 `.claude/agents/{유형}.md`를 읽고 그 역할 정의대로 일하라. 사전 로딩 스킬 `.claude/skills/{스킬}/SKILL.md`도 먼저 읽는다."를 붙인다.
- 워크플로: `pending-waves.mjs`에 `--fallback-agents`를 붙인다. 워크플로가 같은 방식으로 `general-purpose`를 실행한다.

## 산출물 경로

| 파일 | 만드는 쪽 | 읽는 쪽 |
| --- | --- | --- |
| `_workspace/01_architect_spec.md` | 설계자 | 모두 |
| `_workspace/01_architect_architecture.md` | 설계자 | 구현·검증·UX |
| `_workspace/01_architect_plan.json` | 설계자 | 메인 스크립트, 워크플로 |
| `_workspace/02_workflow_args_r{n}.json` | `pending-waves.mjs` | 워크플로 |
| `_workspace/02_workflow_result_r{n}.json` | 메인(워크플로 반환값 저장) | `record-build.mjs` |
| `_workspace/02_build_status.json` | `record-build.mjs` | 0단계, `pending-waves.mjs` |
| `_workspace/run_meta.json` | 메인 | 0단계, 재개 |
| `_workspace/03_qa_integration.md` | 검증 담당 | 4단계 |
| `_workspace/03_reviewer_ux_report.md` | UX 검토 담당(브라우저 검토 모드) | 4단계 |
| `_workspace/03_reviewer_mcp_report.md` | UX 검토 담당(MCP 검토 모드) | 4단계 |
| `_workspace/04_fix_round{n}.md` | 메인 | 5단계 |
| `_workspace/05_report.md` | 메인 | 사용자 |

스크립트 경로 앞부분 `.claude/skills/pixel-editor-orchestrator/scripts/`를 아래에서는 `$S`로 줄여 쓴다. 모든 명령은 프로젝트 루트에서 실행한다.

## 0단계: 기존 작업 확인

`_workspace/`의 파일을 보고 시작 지점을 정한다.

| 상태 | 요청 | 시작 지점 |
| --- | --- | --- |
| `01_architect_plan.json` 없음 | 무엇이든 | 1단계(새 설계) |
| 계획 있음, `02_build_status.json` 없음 | 빌드 시작·이어서 | 2단계 |
| 빌드 상태에 `pass`가 아닌 항목 있음 | 이어서·재실행 | 2단계(남은 항목만) |
| 모든 항목 `pass`, 3단계 보고서 없음 | 이어서 | 3단계 |
| 완료된 상태 | 기능 추가·변경 | 1단계(개정 모드) → 2단계 이후 |
| 완료된 상태 | 버그 수정 | "후속 요청 처리"의 버그 수정 흐름 |
| 완료된 상태 | 특정 항목만 다시 | 2단계(`--only`, `--include-passed`) |
| 완료된 상태 | 검증·UX 검토만 다시 | 3단계 |
| 무엇이든 | 처음부터 다시 설계 | 사용자에게 확인한다. 소스 코드를 지우거나 덮어쓰게 되므로 되돌리기 어렵다. 승인하면 `_workspace/`를 `_workspace_{YYYYMMDD-HHMM}/`로 옮기고 1단계부터 |

`run_meta.json`에 끝나지 않은 워크플로 기록(`status: "interrupted"`)이 있으면 2단계의 "재개"를 먼저 검토한다.

## 1단계: 설계

**실행 모드:** 서브에이전트 위임(단발, `name` 없음)

1. `_workspace/`가 없으면 만든다.
2. 설계자를 호출한다.
   ```
   Agent(
     subagent_type: "editor-architect",
     description: "픽셀 에디터 설계",
     prompt: "모드: {새 설계 | 개정}
              사용자 요청: {원문}
              참고 이미지: 프로젝트 루트의 314x680bb.webp, 400x400bb-75.webp (분석은 pixel-art-domain 스킬 references/reference-style.md)
              {개정 모드라면: 변경 요청, 계약 변경 요청 목록(02_workflow_result의 contractRequests), 이전 빌드 상태 경로}
              {MCP 서버 추가라면: 연결 방식(헤드리스·실시간·둘 다) — pixel-mcp 스킬 8절}
              editor-design 스킬의 절차와 완료 조건을 따르라."
   )
   ```
   MCP 서버를 처음 추가할 때 연결 방식은 사용자가 정한다. 요청에 없으면 "둘 다"(같은 도구 목록, 브라우저 탭이 연결되어 있으면 실시간, 없으면 헤드리스)를 기본값으로 넘기고 5단계 보고에 적는다.
3. 설계자 보고를 받으면 메인이 직접 다시 확인한다.
   ```bash
   node .claude/skills/editor-design/scripts/validate-plan.mjs _workspace/01_architect_plan.json
   npm run typecheck
   ```
   실패하면 오류 출력을 넣어 설계자를 한 번 더 호출한다.
4. 사용자에게 MVP 기능 목록, 미룬 기능, 웨이브·항목 수를 서너 줄로 알리고 바로 2단계로 간다. 사용자가 "설계 먼저 보여 줘"라고 했거나, 설계자가 사용자 확인이 필요한 결정을 보고했으면 여기서 멈추고 확인받는다.

## 2단계: 구현

**실행 모드:** 워크플로 조율(`.claude/workflows/pixel-editor-build.js`)

1. 워크플로 입력을 만든다. `{n}`은 이번 실행 회차다(`run_meta.json`의 기록 수 + 1).
   ```bash
   node $S/pending-waves.mjs --out _workspace/02_workflow_args_r{n}.json
   ```
   - 종료 코드 3은 실행할 항목이 없다는 뜻이다. 3단계로 간다.
   - `editor-engineer`·`qa-inspector`가 사용 가능 유형 목록에 없으면 `--fallback-agents`를 붙인다("에이전트 유형이 등록되지 않았을 때" 참고).
   - "의존 항목이 통과하지 않았고 이번 실행에도 없다" 경고가 나오면 그 의존 항목을 `--only`에 함께 넣는다.
2. 워크플로를 실행한다. `args`에는 파일 내용을 JSON 값 그대로 넣는다. 문자열로 감싸면 스크립트가 웨이브 배열을 읽지 못한다.
   ```
   Workflow(name: "pixel-editor-build", args: <02_workflow_args_r{n}.json의 JSON 값>)
   ```
   이름으로 찾지 못하면 `Workflow(scriptPath: ".claude/workflows/pixel-editor-build.js", args: ...)`로 실행한다.
3. 받은 `runId`를 `run_meta.json`의 `runs` 배열에 `{ "run": n, "runId": "...", "args": "...", "status": "running" }`으로 적는다.
4. 완료 알림을 기다린다. 결과를 미리 단정하지 않는다. 기다리는 동안 0단계에서 확인하지 못한 것(사용자 요청의 세부 사항 등)을 정리한다.
5. 반환값을 `_workspace/02_workflow_result_r{n}.json`에 저장하고 상태 파일에 합친다. 시각은 `date -Iseconds`로 얻는다.
   ```bash
   node $S/record-build.mjs --result _workspace/02_workflow_result_r{n}.json --run-id {runId} --at {시각}
   ```
   `run_meta.json`의 해당 기록을 `status: "done"`으로 바꾼다.
6. 결과에 따라 진행한다.
   - `contractRequests`가 있으면 1단계를 개정 모드로 호출해 처리한 뒤 2단계를 다시 실행한다.
   - `fail`·`skipped` 항목이 있으면 2단계를 한 번 더 실행한다(새 구현 담당이 새로 시도한다). 같은 사용자 요청 안에서 2단계는 최대 3회까지만 실행한다. 그래도 남으면 미해결 항목으로 5단계에 보고한다.
   - `stoppedAt`이 있으면 해당 웨이브 게이트의 `issues`를 읽는다. 계약 문제면 1단계 개정, 아니면 2단계를 다시 실행한다.
   - `record-build.mjs`가 "다음 설계 개정 때 넘길 계약 지적"을 출력하면 그 목록을 기억해 두었다가 다음 1단계 개정 프롬프트에 함께 넣는다. minor라서 그것 때문에 바로 개정하지는 않는다.
   - 모두 `pass`면 3단계로 간다.

### 재개

워크플로가 중간에 끊겼으면(세션 종료, 사용자 중지) 원인이 풀린 뒤 같은 스크립트와 같은 `args`로 `Workflow(scriptPath: <첫 실행 결과에 나온 스크립트 경로>, resumeFromRunId: "{runId}", args: ...)`를 실행한다. 바뀌지 않은 앞부분 에이전트 호출은 캐시 결과를 쓴다. 워크플로 스크립트를 고쳤다면 고친 지점부터 다시 실행된다.

## 3단계: 통합 검증

**실행 모드:** 서브에이전트 위임(병렬 2명, 한 메시지에서 함께 호출)

```
Agent(subagent_type: "qa-inspector", description: "에디터 통합 검증",
      prompt: "통합 검증 모드. 계획 _workspace/01_architect_plan.json, 명세 _workspace/01_architect_spec.md,
               아키텍처 _workspace/01_architect_architecture.md. {이전 보고서가 있으면 경로}
               editor-qa 스킬 4절을 따르고 _workspace/03_qa_integration.md에 쓴다.")
Agent(subagent_type: "pixel-ux-reviewer", description: "에디터 UX 검토",
      prompt: "모드: 브라우저 검토. 명세 _workspace/01_architect_spec.md, 아키텍처(디버그 훅) _workspace/01_architect_architecture.md.
               {이전 보고서가 있으면 경로} pixel-ux-review 스킬을 따르고 _workspace/03_reviewer_ux_report.md에 쓴다.")
Agent(subagent_type: "pixel-ux-reviewer", description: "MCP 서버 검토",     // src/mcp/server.ts가 있을 때만
      prompt: "모드: MCP 검토. 명세 _workspace/01_architect_spec.md(아키텍처 문서와 src/mcp/ 소스는 읽지 않는다).
               {이전 보고서가 있으면 경로} pixel-mcp-review 스킬을 따르고 _workspace/03_reviewer_mcp_report.md에 쓴다.")
```

- 두 UX 검토는 같은 개발 서버(포트 5180)를 쓴다. 먼저 뜬 쪽이 띄운 서버를 다른 쪽이 그대로 쓰고, 자기가 띄운 서버만 끈다. 한쪽이 서버를 먼저 꺼서 다른 쪽 검사가 실패하는 일을 막으려면 메인이 3단계 전에 `npm run dev -- --port 5180 --strictPort`를 백그라운드로 띄워 두고 3단계가 끝난 뒤 끈다.
- MCP 서버가 있으면 실시간 확인(MCP 서버 + 브라우저 탭)을 담당마다 다른 개발 서버·브리지 포트 쌍으로 격리한다. 같은 브리지 포트를 함께 쓰면 한 담당의 탭이 다른 담당의 MCP 서버에 붙어 결과가 섞인다(개정 6 재검증에서 실제로 겪었다). 개발 서버의 탭은 서버를 띄울 때의 `PXE_MCP_PORT`로 접속하므로, 같은 값을 MCP 세션 환경에도 준다. 각 프롬프트에 자기 쌍을 적는다.

  | 담당 | 개발 서버 | 브리지(`PXE_MCP_PORT`) | 띄우는 쪽 |
  | --- | --- | --- | --- |
  | 브라우저 검토 | 5180 | 5199(기본값) | 메인 |
  | MCP 검토 | 5280 | 5299 | 메인(`PXE_MCP_PORT=5299 npm run dev -- --port 5280 --strictPort`) |
  | 통합 검증 | 5181 | 5198 | 검증 담당 |

  기본 포트로 고정된 확인 스크립트(예: 설계자가 만든 `r6-run.sh`)를 다른 쌍에서 돌릴 수 없으면, 그 스크립트는 한 담당만 실행하게 프롬프트에 적는다.
- Chrome 확장 프로그램이 연결되지 않았으면 UX 검토 담당이 설치된 Chrome을 헤드리스로 띄워 검토한다(`pixel-ux-review` 2절 5번). 그래도 `browser_available: false`가 오면 메인이 같은 절차를 직접 시도하고, 그것도 안 되면 UX 검토를 "미실행"으로 5단계에 보고한다.
- MCP 검토가 `server_started: false`를 돌려주면 4단계에서 서버 시작 문제부터 고친다. `live_available: false`는 실시간 점검만 미실행으로 5단계에 보고한다.
- 보고서의 문제를 모은다. 같은 증상을 여러 담당이 각각 보고했으면 하나로 합치고 출처를 모두 적는다.

## 4단계: 결함 수정

**실행 모드:** 서브에이전트 위임

1. blocker·major 문제만 대상으로 한다. minor는 5단계 보고에 목록으로 남긴다.
2. 문제마다 의심 파일을 소유한 계획 항목을 찾아(plan.json의 `owns`) 항목별로 묶는다. 의심 파일이 불분명하면 먼저 `qa-inspector`를 버그 조사 모드로 호출해 원인 파일을 찾는다.
3. 묶음끼리 파일이 겹치지 않으면 한 메시지에서 `editor-engineer`를 묶음마다 하나씩 호출한다. 겹치면 차례로 호출한다.
   ```
   Agent(subagent_type: "editor-engineer", description: "결함 수정 {항목 id}",
         prompt: "수정 모드. 항목 정의: {plan.json의 항목 JSON}. 검증 결과: {해당 문제 목록 JSON}.
                  계획 _workspace/01_architect_plan.json. editor-build 스킬 7절을 따르라.")
   ```
   계약 파일을 바꿔야 고칠 수 있는 문제는 1단계 개정 모드로 넘긴다.
4. 수정 내용을 `_workspace/04_fix_round{n}.md`에 적고(문제, 담당 항목, 수정 파일, 구현 담당 보고 요약), `node .claude/skills/editor-qa/scripts/verify.mjs`로 전체 검사를 실행한다. MCP 파일을 고쳤으면 `node .claude/skills/pixel-mcp-review/scripts/mcp-session.mjs --list-only --out _workspace/tmp/mcp/fix{n}`과 `mcp-coverage.mjs --tools _workspace/tmp/mcp/fix{n}/tools.json`도 실행한다.
5. 3단계를 다시 실행하되, 이전 보고서 경로를 넘겨 이전 문제의 재현 여부부터 확인하게 한다.
6. 4단계는 최대 2회 반복한다. 남은 문제는 미해결로 5단계에 보고한다.

## 5단계: 보고

`_workspace/05_report.md`를 쓰고 사용자에게 요약한다.

- 실행 방법(`npm install`, `npm run dev`, 접속 주소)과 구현된 기능 목록
- 검증 결과: 항목 통과 수, 통합 검증·UX 검토의 통과·실패·미확인 수
- 미해결 문제와 미룬 기능(이유 포함)
- 이번 실행에서 정한 기본값(사용자가 정하지 않아 설계자가 고른 것)
- MCP 서버가 있으면 사용 방법: Claude Code를 프로젝트 폴더에서 다시 시작하면 `.mcp.json`의 `pixel-editor` 서버 승인 창이 뜬다는 것, `/mcp`로 연결 상태를 보는 법, 실시간 연결을 쓰려면 `npm run dev`로 띄운 에디터 탭을 열어 둔다는 것, 커버리지 숫자(액션·훅 함수 중 도구로 연결된 수와 제외 항목)
- 다음에 요청할 수 있는 작업 예시(기능 추가, 특정 기능 재검토)

## 후속 요청 처리

| 요청 예 | 흐름 |
| --- | --- |
| "잔상 기능 추가해 줘", "GIF 내보내기도 넣어 줘" | 1단계 개정 모드 → 2단계(새 웨이브만) → 3단계 → 4단계 → 5단계 |
| "채우기가 이상하게 번져", "외곽선이 두 줄로 나와" | `qa-inspector` 버그 조사 → 4단계(해당 묶음만) → 해당 기능만 3단계 재검토 → 5단계 |
| "core-outline 항목만 다시 구현해 줘" | 2단계 `pending-waves.mjs --only core-outline --include-passed` → 3단계 |
| "UX 검토만 다시 해 줘" | 3단계의 UX 검토 담당만(브라우저 검토 모드) |
| "Claude Code에서 쓸 MCP 붙여 줘", "MCP 서버 추가해 줘" | 1단계 개정 모드(MCP 연결 방식 포함) → 2단계 → 3단계(MCP 검토 포함) → 4단계 → 5단계 |
| "MCP에 미리보기 도구 추가해 줘", "MCP 도구 설명 고쳐 줘" | 1단계 개정 모드(커버리지 표·계약 변경이 없으면 수정 항목만) → 2단계 → 3단계의 MCP 검토만 → 5단계 |
| "MCP 검토만 다시 해 줘" | 3단계의 UX 검토 담당만(MCP 검토 모드) |
| "이어서 해 줘", "남은 거 마저" | 0단계 표대로 |

## 오류 처리

| 상황 | 대응 |
| --- | --- |
| 설계자가 완료 조건을 통과하지 못함 | 오류 출력을 넣어 한 번 더 호출한다. 다시 실패하면 실패한 명령과 출력을 사용자에게 보고하고 멈춘다 |
| `npm install` 실패(네트워크) | 한 번 다시 시도한다. 다시 실패하면 오류 원문을 보고한다. 프록시 설정을 바꾸지 않는다 |
| 워크플로 개별 에이전트 실패 | 워크플로가 해당 항목을 `fail`로 기록한다. 2단계 6번 규칙으로 다시 실행한다 |
| 워크플로 전체 실패·중단 | 실행 기록(`journal.jsonl`)에서 마지막으로 끝난 호출을 확인하고, 원인을 고친 뒤 재개한다 |
| 사용량 한도 소진, 인증 만료, 권한 거부 | 다시 시도하거나 재개하지 않는다. 남은 한도만 쓰기 때문이다. `02_build_status.json`과 실제 소스 파일을 열어 어디까지 진행됐는지 확인하고, 누락 내용을 `_workspace/run_meta.json`의 해당 기록(`status: "interrupted"`, `reason`)에 적은 뒤 사용자에게 보고한다. 사용량 한도라면 풀리는 시각도 알린다. 메인은 직접 확인한 사실만 기록하고, 에이전트의 판단(어떤 지적을 왜 받아들이지 않았는지 등)은 추측해 채우지 않는다 |
| 결과가 비어 있음 | 성공으로 판단하지 않는다. `journal.jsonl`에서 각 에이전트의 실제 반환값을 확인한다 |
| 통합 검증과 UX 검토의 판정이 다름 | 둘 다 지우지 않고 출처와 함께 적는다. 브라우저에서 재현된 결과를 우선 근거로 삼되, 4단계에서 둘 다 확인한다 |
| 절반이 넘는 항목이 `fail` | 다시 실행하기 전에 사용자에게 알린다. 계획 자체(항목 크기, 계약)가 원인일 가능성이 높으므로 1단계 개정을 제안한다 |
| MCP 서버가 시작되지 않음(`server_started: false`) | `server-stderr.log`로 원인을 확인해 4단계에서 서버 진입점 항목을 고친다. stdout에 로그가 섞인 경우가 가장 흔하다. 다시 고쳐도 시작되지 않으면 MCP 검토를 "미실행"으로 보고한다 |
| 실시간 포트를 다른 세션이 쓰고 있음 | 실패로 보지 않는다. 사용자의 Claude Code 세션이 이미 서버를 띄운 경우다. 헤드리스 점검 결과로 판정하고, 실시간 점검은 사용자 세션을 닫은 뒤 다시 하자고 5단계에 적는다 |

## 테스트 시나리오

### 정상 흐름

1. 사용자가 "참고 이미지 같은 게임용 픽셀 에디터 만들어줘"라고 요청한다. `_workspace/`가 없어 1단계부터 시작한다.
2. 설계자가 명세·아키텍처·계획(예: 웨이브 4개, 항목 16개)과 스캐폴드를 만들고 완료 조건을 통과한다. 메인이 `validate-plan.mjs`로 다시 확인한다.
3. `pending-waves.mjs`가 16개 항목으로 args를 만들고 워크플로가 실행된다. 항목마다 구현 → 검증(필요하면 수정) → 웨이브 게이트를 거쳐 모두 `pass`가 된다. `record-build.mjs`가 상태를 기록한다.
4. 3단계에서 통합 검증과 UX 검토가 병렬로 실행된다. major 문제 2건이 나와 4단계에서 고치고 3단계를 다시 실행해 통과한다.
5. 예상 결과: `npm run dev`로 에디터가 열리고, `_workspace/05_report.md`에 실행 방법과 검증 결과가 있다.

### 오류 흐름 1: 계약 변경 요청

1. 2단계에서 `tools-select` 항목의 구현 담당이 선택 영역 타입이 계약에 없다며 `blocked`를 반환한다. 이 항목에 의존하는 W3 항목 2개는 `skipped`가 된다.
2. 메인이 `contractRequests`를 1단계 개정 모드 프롬프트에 넣어 설계자를 호출한다. 설계자가 계약 파일에 타입을 추가하고 `plan_revision`을 2로 올린다.
3. `pending-waves.mjs`가 `blocked`·`skipped` 항목 3개로 args를 만들고 워크플로를 다시 실행한다.
4. 예상 결과: 3개 항목이 `pass`가 되고 `02_build_status.json`의 `runs`에 실행 기록이 2개 남는다.

### 오류 흐름 2: 브라우저 자동화 불가

1. 3단계에서 UX 검토 담당이 Chrome 확장 프로그램에 연결하지 못한다.
2. UX 검토 담당이 `_workspace/tmp/e2e/`에 `playwright-core`를 설치하고, 설치된 Chrome을 헤드리스로 띄워 같은 검사를 한다. 반환값의 `mode`는 `"headless"`다.
3. 설치된 Chrome도 없으면 `browser_available: false`가 오고, 5단계 보고에 "UX 검토 미실행"과 사용자가 직접 확인할 항목(P1~P7)이 적힌다.

### 정상 흐름 2: MCP 서버 추가

1. 완성된 에디터에 사용자가 "Claude Code가 에디터를 다 쓸 수 있게 MCP 추가해 줘"라고 요청한다. 0단계 표의 "완료된 상태 + 기능 추가"라 1단계 개정 모드로 간다.
2. 설계자가 `pixel-mcp` 스킬대로 `src/mcp/types.ts`(커버리지 표 포함)와 `PxeDebugApi` 확장을 계약으로 쓰고, MCP 의존성을 설치하고, 새 웨이브(예: `R5-W1`~`R5-W4`)에 항목을 추가한다.
3. 2단계 워크플로가 새 웨이브만 실행한다. 구현 담당은 `editor-build` 2절 6번 안내로 `pixel-mcp`를 읽고 구현한다.
4. 3단계에서 통합 검증, 브라우저 검토, MCP 검토가 병렬로 실행된다. MCP 검토 담당은 소스를 보지 않고 도구 설명만으로 참고 화풍 시나리오를 완성한다.
5. 예상 결과: `.mcp.json`이 있고, `mcp-coverage.mjs` 오류 0건, `_workspace/03_reviewer_mcp_report.md`에 M·E·L 점검 결과가 있으며, 5단계 보고에 Claude Code에서 서버를 승인하고 쓰는 방법이 있다.

### 오류 흐름 3: MCP 서버 시작 실패

1. 3단계 MCP 검토에서 `mcp-session.mjs --list-only`가 종료 코드 2로 끝나고 `server_started: false`가 온다. `server-stderr.log`에는 오류가 없고 연결 직후 JSON 해석 오류가 났다.
2. 메인이 stdout 오염(어떤 모듈이 `console.log`를 부름)으로 판단해 4단계에서 서버 진입점 항목을 가진 구현 담당에게 수정을 맡긴다. 수정 뒤 `--list-only`를 다시 실행해 종료 코드 0을 확인한다.
3. MCP 검토만 다시 실행한다. 예상 결과: `server_started: true`이고 M1이 통과한다.

## 하네스 유지 보수

- 워크플로 스크립트(`.claude/workflows/pixel-editor-build.js`)를 고친 뒤에는 `node $S/dryrun-workflow.mjs`로 가짜 에이전트 모의 실행을 돌려 10개 시나리오가 모두 통과하는지 확인한다.
- `plan.json` 필드를 바꾸면 `editor-design/references/plan-schema.md`, `validate-plan.mjs`, `pending-waves.mjs`, 워크플로 프롬프트를 함께 고친다.
