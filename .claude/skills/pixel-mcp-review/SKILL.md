---
name: pixel-mcp-review
description: "완성된 픽셀 에디터 MCP 서버를 Claude Code와 같은 입장에서 실제로 호출해 보며, Claude가 에디터 기능을 빠짐없이 쓸 수 있는지 검토하는 절차다. stdio 시작 확인, 기능 커버리지 계산, 도구 설명만 보고 참고 화풍 시나리오를 MCP 도구로 완성하기, 오류 문구·경로 제한·실행 취소 확인, 브라우저 탭과의 실시간 연결 확인을 다룬다. pixel-ux-reviewer 에이전트가 MCP 검토 모드에서 따르며, 사용자가 'MCP 검토', 'MCP 도구 써 보고 문제 찾아줘', 'Claude Code에서 에디터가 잘 조작되는지 확인'을 요청할 때도 사용한다. 브라우저 화면 사용성 검토는 pixel-ux-review, 코드 단위 검증은 editor-qa가 맡는다."
---

# 픽셀 에디터 MCP 검토 절차

단위 테스트가 모두 통과해도 Claude Code에서 쓰면 문제가 생길 수 있다. 서버가 stdout에 로그를 섞어 연결이 끊기거나, 도구 설명이 모호해 Claude가 좌표 방향을 거꾸로 넣거나, 오류 문구가 "invalid"뿐이라 다음 호출을 고칠 수 없는 경우다. 이 검토는 Claude Code가 서버를 띄우는 방식 그대로 서버를 띄우고, **소스 코드를 보지 않고 도구 목록과 설명만으로** 참고 화풍 캐릭터를 끝까지 만든다.

규칙의 기준은 `pixel-mcp` 스킬이다. 판정이 애매하면 그 스킬의 해당 절을 근거로 적는다.

## 1. 원칙

- 소스 파일을 고치지 않는다. 결함을 찾으면 재현 단계(호출 목록)와 의심 파일을 보고한다.
- 시나리오를 짤 때 `src/mcp/` 소스를 읽지 않는다. `tools.json`(도구 이름·설명·스키마)과 서버 안내문만 본다. 소스를 읽으면 설명이 부족해도 알아서 맞게 호출하게 되어, Claude Code 사용자가 겪을 문제를 놓친다. 설명만으로 정하기 어려웠던 점은 "추측한 점"으로 모두 적는다.
- 모든 판정에 근거를 남긴다: `session.json`의 단계 결과, `mcp-coverage.mjs` 출력, `png-inspect.mjs` 출력, 미리보기 이미지 관찰.
- 임시 파일은 `_workspace/tmp/mcp/` 아래에 둔다. 시나리오의 내보내기 경로도 이 아래로 준다.

스크립트 경로 앞부분 `.claude/skills/pixel-mcp-review/scripts/`를 아래에서는 `$M`으로 줄여 쓴다. 모든 명령은 프로젝트 루트에서 실행한다.

## 2. 준비와 정적 점검

```bash
mkdir -p _workspace/tmp/mcp
node $M/mcp-session.mjs --list-only --out _workspace/tmp/mcp/list
node $M/mcp-coverage.mjs --tools _workspace/tmp/mcp/list/tools.json
```

`mcp-session.mjs`는 `.mcp.json`의 `pixel-editor` 항목 명령으로 서버를 띄운다. `@modelcontextprotocol/sdk`를 찾지 못한다고 나오면 `npm install`이 안 된 것이므로 보고서에 적고 멈춘다.

| ID | 검사 | 통과 기준 |
| --- | --- | --- |
| M1 | stdio 시작 | `--list-only` 종료 코드 0, `connectMs` 5,000 이하, `server-stderr.log`에 예외 스택이 없다 |
| M2 | 커버리지 | `mcp-coverage.mjs` 오류 0건. 제외 항목의 사유가 `pixel-mcp` 2절 제외 기준(사람 포인터·화면 좌표 전용)에 맞는다 |
| M3 | 도구 정의 크기 | 도구 25~45개, `approxToolTokens` 12,000 이하. 넘으면 minor로 적고 묶을 수 있는 도구를 제안한다 |
| M4 | 설명 품질 | 커버리지 경고(짧은 설명, 매개변수 설명 없음)가 0건이거나, 남은 경고마다 실제로 문제가 아닌 이유가 있다. 서버 안내문에 좌표 기준, 색 형식, 레이어 번호 방향, 대상(헤드리스·실시간) 설명이 있다 |

## 3. 헤드리스 시나리오

`pixel-art-domain` 스킬의 `references/reference-style.md` 3절 검증 시나리오 9단계를 MCP 도구만으로 실행한다. 대상은 헤드리스로 고정한다(상태 도구로 확인하고, 필요하면 대상 전환 도구로 `headless`를 지정한다).

1. `tools.json`과 `session.json`의 `instructions`(첫 실행 뒤)만 읽고 `_workspace/tmp/mcp/scenario.json`에 호출 목록을 쓴다. 형식은 `mcp-session.mjs` 머리 주석에 있다. 단계마다 `label`에 시나리오 번호를 넣는다(예: `"3-몸 실루엣"`).
2. 몸 실루엣은 화소 격자 그리기 도구로 그린다. 2등신 캐릭터(머리가 몸의 절반쯤)를 28×28 안에 문자 격자로 그린다. 펜·채우기·도형은 실제 도구 경로를 타는 도구로 최소 한 번씩 부른다.
3. 단계마다 확인용 읽기 호출(요약, 화소 격자 읽기, 색별 화소 수)을 넣는다. 4·5단계(외곽선) 앞뒤, 6단계(프레임) 뒤, 8단계(색 교체) 앞뒤에는 미리보기 이미지 호출을 넣는다.
4. 9단계 내보내기는 `_workspace/tmp/mcp/out/` 아래 경로로 한다.
5. 실행한다.
   ```bash
   node $M/mcp-session.mjs --calls _workspace/tmp/mcp/scenario.json --out _workspace/tmp/mcp/run1
   ```
6. 판정한다.
   - 각 단계의 "확인" 항목을 읽기 호출 결과로 판정한다.
   - `images/`의 미리보기를 Read 도구로 열어 본다. 캐릭터 실루엣, 이중 외곽선(안쪽 검정, 바깥쪽 시안), 색 교체 결과를 눈으로 알아볼 수 있는지, 화소 경계가 흐리지 않은지 적는다. Claude는 이 이미지만 보고 작업을 고치므로, 알아보기 어려우면 문제다.
   - 내보낸 시트를 검사한다.
     ```bash
     node .claude/skills/pixel-ux-review/scripts/png-inspect.mjs _workspace/tmp/mcp/out/<시트>.png \
       --expect-size 192x32 --grid 32x32 --sheet-json _workspace/tmp/mcp/out/<시트>.json \
       --palette "#080808,#08f8f8,#c808f8,#f8f8f8,#c8c8d8,#181828,#f8e8c8,#f8d808"
     ```
7. 시나리오를 끝내는 데 쓴 호출 수, 첫 시도에서 실패한 호출 수와 그 이유, 설명만으로 정하기 어려워 추측한 점을 적는다. 첫 시도에서 실패한 호출은 오류 문구만 보고 고쳐서 다시 실행한다. 오류 문구만으로 고칠 수 없었으면 그 오류를 major로 적는다.

## 4. 오류·경계 점검

`_workspace/tmp/mcp/edges.json`에 호출 목록을 따로 만들어 실행한다. 실패해야 하는 호출에는 `"expectError": true`를 붙인다.

| ID | 검사 | 통과 기준 |
| --- | --- | --- |
| E1 | 범위 밖 좌표·없는 레이어·없는 프레임 | `isError`이고 문구에 허용 범위나 있는 값 목록이 들어 있다 |
| E2 | 잘못된 색 형식(`red`, `#fff`) | `isError`이고 문구에 올바른 형식 예가 있다 |
| E3 | 경로 제한 | `../x.png`, `/tmp/x.png` 같은 루트 밖 경로가 `isError`이고 파일이 생기지 않는다(`ls`로 확인) |
| E4 | 덮어쓰기 보호 | 같은 경로로 두 번 내보내면 두 번째가 `isError`다. `overwrite: true`면 성공한다 |
| E5 | 실행 취소 | 화소를 바꾸는 도구(격자 그리기, 획, 채우기, 외곽선, 색 교체, 선택 영역 지우기)마다 호출 → 실행 취소 → 셀 해시가 호출 전과 같다 |
| E6 | 읽기 상한 | 큰 문서(예: 256×256)에서 전체 격자 읽기를 요청하면 잘라서 돌려주고 나머지를 읽는 방법을 알려 준다. 결과 텍스트가 20,000자를 넘지 않는다 |
| E7 | 서버 유지 | E1~E6 뒤에도 같은 세션의 다음 호출(상태 도구)이 성공한다 |

## 5. 실시간 연결 점검

브라우저 탭과 MCP 서버를 동시에 띄워야 한다. 브라우저는 `pixel-ux-review` 스킬 2절의 개발 서버(포트 5180)와 헤드리스 실행기를 쓴다. 오케스트레이터가 다른 개발 서버·브리지 포트 쌍(예: 5280·`PXE_MCP_PORT=5299`)을 주면 그 쌍을 쓴다. MCP 세션도 같은 `PXE_MCP_PORT`로 띄워야(`PXE_MCP_PORT=5299 node .../mcp-session.mjs ...`) 그 탭이 붙는다. 다른 담당과 같은 브리지 포트를 쓰면 탭이 엉뚱한 서버에 붙으므로, 실행 결과에서 연결된 탭이 하나이고 주소가 자기 개발 서버인지 확인한다. Chrome 확장 프로그램 도구는 이 점검에 쓰지 않는다. MCP 서버와 브라우저 탭을 같은 시간대에 붙잡아 두어야 하는데, 확장 프로그램 도구는 호출 사이에 시간을 맞추기 어렵기 때문이다.

1. 개발 서버를 띄운다(`pixel-ux-review` 2절 1번). 헤드리스 실행기 준비도 같은 절 5번을 따른다.
2. 브라우저 시나리오 `_workspace/tmp/mcp/live-browser.mjs`를 쓴다. 페이지를 열어 두고 0.5초마다 `window.__pxe.colorCounts('all')`과 연결 표시 상태를 기록하다가, 연 지 8초 뒤 사용자 편집을 흉내 낸다(`window.__pxe.stroke('pen', [{x: 0, y: 0}])`). 25초 동안 기록한 시간표를 돌려준다.
   ```js
   export default async function (page, h) {
     const timeline = [];
     const t0 = Date.now();
     let userEdited = false;
     while (Date.now() - t0 < 25000) {
       if (!userEdited && Date.now() - t0 > 8000) {
         await page.evaluate(() => window.__pxe.stroke('pen', [{ x: 0, y: 0 }]));
         userEdited = true;
       }
       timeline.push(await page.evaluate(() => ({ counts: window.__pxe.colorCounts('all'), notice: window.__pxe.summary().notice })));
       await page.waitForTimeout(500);
     }
     await h.shot('mcp-live-end');
     return { timeline };
   }
   ```
3. MCP 쪽 호출 목록 `_workspace/tmp/mcp/live.json`: 실시간 연결 대기(`until`, 상태 도구 결과에서 대상이 live인지 정규식으로 확인, 제한 20초) → 격자 그리기 → 대기 10초 → (0,0) 화소 읽기 → 미리보기.
4. MCP 세션을 먼저 백그라운드로 띄워 WebSocket 포트를 열고, 1초 뒤 브라우저 시나리오를 실행한다.
   ```bash
   node $M/mcp-session.mjs --calls _workspace/tmp/mcp/live.json --out _workspace/tmp/mcp/live1 > _workspace/tmp/mcp/live1.log 2>&1 &
   sleep 1
   node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/tmp/mcp/live-browser.mjs --url http://localhost:5180/ > _workspace/tmp/mcp/live-browser.json
   wait
   ```

| ID | 검사 | 통과 기준 |
| --- | --- | --- |
| L1 | 연결 | `until` 단계가 제한 시간 안에 통과한다. 상태 도구가 연결된 탭 주소를 보여 준다 |
| L2 | Claude → 화면 | MCP 격자 그리기 뒤 브라우저 시간표의 `colorCounts`가 그린 내용만큼 바뀐다 |
| L3 | 화면 → Claude | 브라우저에서 8초에 칠한 (0,0)이 MCP 화소 읽기 결과에 보인다 |
| L4 | 연결 표시 | 연결 중에 브라우저 화면(스크린숏)이나 알림에 Claude 연결 상태가 보인다 |
| L5 | 끊김 처리 | 브라우저 시나리오가 끝난 뒤(탭 닫힘) 실시간 대상으로 호출하면 `isError`이고 문구에 탭을 다시 열라는 안내가 있다. `auto` 대상이면 헤드리스로 돌아가고 상태 도구가 그 사실을 알린다. 이 확인은 `live.json` 끝에 대기 20초 뒤 호출을 넣어 본다 |
| L6 | 포트 사용 중 | MCP 세션 두 개를 동시에 띄우면 두 번째 서버도 시작되고(M1 기준), 상태 도구가 실시간 연결을 쓸 수 없는 이유를 알려 주며, 헤드리스 도구는 정상 동작한다 |
| L7 | 사람 획 도중 Claude 편집 | 브라우저 시나리오가 `page.mouse.down()` 후 몇 칸 끌어 둔 채(획 진행 중) 기다리는 동안 MCP가 격자 그리기를 부른다. 그 뒤 마우스를 뗀다. 사람의 획과 MCP 그림이 둘 다 셀에 남거나, MCP 호출이 "사용자가 그리는 중" 같은 이유로 실패한다. 사람의 획이 경고 없이 사라지면 major다 |
| L8 | 대화상자를 부를 수 있는 도구 | 실시간 대상에서 실패하면 UI가 오류 대화상자를 띄울 만한 도구(자동 저장 복원·버리기, 프로젝트 열기 실패 등)를 실패 조건으로 부른다. 몇 초 안에 원인이 맞는 `isError`가 오고, 탭 스크린숏에 모달이 남지 않는다. 시간 제한 오류("탭이 멈췄다")가 오거나 모달이 남으면 major다 |

- 시간표와 MCP 단계의 시각이 어긋나 판정이 애매하면 대기 시간을 늘려 한 번 더 실행한다. 두 번 모두 애매하면 `미확인`으로 적는다.
- 개발 서버를 띄울 수 없거나 Chrome이 없으면 L1~L5, L7, L8을 `미확인`으로 적고 `live_available: false`로 반환한다. L6은 브라우저 없이 확인한다.

## 6. 정리와 보고

- 직접 띄운 개발 서버만 종료한다. 5절 4번 명령은 `wait`로 MCP 세션이 끝날 때까지 기다리므로 남는 세션 프로세스가 없다. L6처럼 세션을 따로 띄웠으면 그때 받은 PID로 직접 끝낸다(`pkill -f`처럼 이름으로 찾아 끝내지 않는다. 사용자의 다른 Claude Code 세션이 띄운 서버까지 끝낼 수 있다).
- 보고서를 `_workspace/03_reviewer_mcp_report.md`에 쓴다.

```markdown
# MCP 검토 결과
## 요약 (통과·실패·미확인 수, Claude Code에서 에디터를 빠짐없이 쓸 수 있는지 판단과 이유)
## 정적 점검 (M1~M4 표, 커버리지 숫자, 제외 항목과 판단)
## 헤드리스 시나리오 (단계별 결과, 호출 수, 첫 시도 실패와 원인, 추측한 점, 미리보기 관찰)
## 오류·경계 (E1~E7 표)
## 실시간 연결 (L1~L8 표)
## 문제 목록 (심각도순: 호출 목록, 기대 결과, 실제 결과, 의심 파일)
```

## 7. 반환 형식

```json
{
  "mode": "mcp",
  "server_started": true,
  "live_available": true,
  "report_path": "_workspace/03_reviewer_mcp_report.md",
  "coverage": { "actions": "53/55 (제외 2)", "hook": "17/18 (제외 1)", "tools": 34, "approx_tool_tokens": 7400 },
  "checks": [{ "id": "E3", "passed": true, "evidence": "export_png {path:'../x.png'} → isError '경로가 프로젝트 폴더 밖이다', ls ../x.png 없음" }],
  "findings": [{ "severity": "major", "area": "mcp-tools", "steps": "draw_pixel_map {rows:[…], layer:1}", "expected": "아래에서 두 번째 레이어에 그린다", "actual": "위에서 두 번째 레이어에 그림", "suspected_files": ["src/mcp/tools-draw.ts"] }]
}
```

심각도 기준은 `editor-qa` 스킬 2절의 표와 같다. 추가로, Claude가 오류 문구나 설명만 보고는 고칠 수 없는 문제(설명과 실제 동작이 다름, 좌표·레이어 방향이 설명과 반대, 오류 문구에 원인이 없음)는 major로 본다. Claude Code 사용자는 소스를 보지 않고 그 정보만으로 일하기 때문이다.
