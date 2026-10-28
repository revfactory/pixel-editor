---
name: pixel-ux-review
description: "완성된 픽셀 에디터를 브라우저에서 실제로 써 보며 게임용 도트 제작에 쓸 수 있는지 검토하는 절차다. 개발 서버 실행, Chrome 자동화로 참고 화풍 시나리오(이중 외곽선 캐릭터, 6프레임 달리기, 색 변형, 스프라이트 시트 내보내기) 실행, 화소 좌표·실행 취소·확대 보간·내보낸 PNG 검사를 다룬다. pixel-ux-reviewer 에이전트가 따르며, 사용자가 '에디터 써 보고 불편한 점 찾아줘', 'UX 검토', '브라우저에서 확인'을 요청할 때도 사용한다. 코드 단위 검증은 editor-qa 스킬이 맡는다."
---

# 픽셀 에디터 사용성 검토 절차

테스트가 모두 통과해도 실제 화면에서는 클릭한 칸 옆이 칠해지거나, 확대 화면이 흐리거나, 내보낸 PNG에 반투명 화소가 섞일 수 있다. 이 검토는 사용자가 에디터로 참고 화풍의 캐릭터를 만드는 과정을 브라우저에서 그대로 따라 하며 그런 결함을 찾는다.

## 1. 원칙

- 소스 파일을 고치지 않는다. 결함을 찾으면 재현 단계와 의심 파일을 보고한다.
- 모든 판정에 근거를 남긴다: 디버그 훅 반환값, 콘솔 메시지, `png-inspect.mjs` 출력, 스크린샷 관찰.
- 브라우저 대화상자(alert, confirm, prompt)를 띄우는 버튼은 누르지 않는다. 대화상자가 뜨면 자동화가 멈춘다. 그런 동작은 디버그 훅으로 대신 실행하고 보고서에 적는다.
- 임시 파일(내보낸 PNG, 로그)은 `_workspace/tmp/ux/` 아래에 둔다.

## 2. 준비

1. 개발 서버를 고정 포트로 띄운다. 이미 떠 있으면 그대로 쓴다.
   ```bash
   mkdir -p _workspace/tmp/ux
   curl -s -o /dev/null -w '%{http_code}' http://localhost:5180/ || \
     (nohup npm run dev -- --port 5180 --strictPort > _workspace/tmp/ux/dev-server.log 2>&1 & echo $! > _workspace/tmp/ux/dev-server.pid)
   ```
   몇 초 뒤 `curl`로 200 응답을 확인한다. 실패하면 `dev-server.log`를 읽고 보고한다.
2. Chrome 도구를 한 번에 불러온다. 도구가 지연 로딩 상태라면 ToolSearch에 다음 목록을 한 번에 넘긴다.
   `select:mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__tabs_create_mcp,mcp__claude-in-chrome__navigate,mcp__claude-in-chrome__computer,mcp__claude-in-chrome__read_page,mcp__claude-in-chrome__find,mcp__claude-in-chrome__javascript_tool,mcp__claude-in-chrome__read_console_messages,mcp__claude-in-chrome__tabs_close_mcp`
3. `tabs_context_mcp`로 현재 탭을 확인하고, 새 탭을 만들어 `http://localhost:5180/`로 이동한다. 사용자가 쓰던 탭은 건드리지 않는다.
4. `javascript_tool`로 `typeof window.__pxe`가 `object`인지 확인한다. 디버그 훅이 없으면 화면 조작만으로 검토하고, 훅이 없다는 사실을 major 문제로 적는다.
5. Chrome 확장 프로그램이 연결되지 않아 Chrome 도구를 쓸 수 없으면 헤드리스 대체 경로를 쓴다. 이 Mac에 설치된 Chrome을 Playwright로 띄워 같은 검사를 한다. 프로젝트 `package.json`은 건드리지 않는다.
   ```bash
   [ -d _workspace/tmp/e2e/node_modules/playwright-core ] || (mkdir -p _workspace/tmp/e2e && echo '{"private":true,"type":"module"}' > _workspace/tmp/e2e/package.json && npm install --prefix _workspace/tmp/e2e --no-audit --no-fund playwright-core)
   node .claude/skills/pixel-ux-review/scripts/headless-run.mjs _workspace/tmp/ux/<시나리오>.mjs --url http://localhost:5180/
   ```
   시나리오 파일은 `export default async function (page, h)` 형태로 `_workspace/tmp/ux/`에 쓴다. `page.mouse.click(x, y)`, `page.keyboard.press('KeyB')`, `page.evaluate(() => window.__pxe...)`로 3~6절 검사를 실행하고, 판정에 쓸 값을 객체로 돌려준다. `h.shot(이름)`은 화면을 저장하고, `h.save(이름, base64)`는 내보낸 파일을 저장한다. 실행기는 콘솔 오류와 페이지 오류를 함께 돌려주며, 브라우저 대화상자가 뜨면 닫고 오류로 기록한다. 정수가 아닌 화면 배율은 두 방식으로 시험한다.
   - `--dpr 1.25`: 화면 흉내다. 레이아웃이 배율 1로 계산되므로 입력 좌표 검사에 쓴다.
   - `--force-dsf 1.25 --width 1280 --height 800`: Chrome을 실제 고배율 화면처럼 띄운다. 캔버스 CSS 크기가 소수가 되어 버퍼 크기가 1 장치 화소 어긋나는 표시 결함은 이 방식에서만 재현된다. 확대 화면의 행·열 높이가 모두 줌 값과 같은지 이 방식으로 확인한다. 이 방식에서는 `page.setViewportSize`를 부르지 않는다. 부르면 강제 배율이 풀려 `devicePixelRatio`가 1로 돌아간다.
   - 디버그 훅의 줌 값은 장치 화소 단위다. 화소 안쪽 지점을 CSS 좌표로 계산할 때는 오프셋을 `devicePixelRatio`로 나눈다.

   헤드리스로 검토했으면 반환값의 `mode`를 `"headless"`로 적는다.
6. 설치된 Chrome도 없어 둘 다 쓸 수 없을 때만 `browser_available: false`로 반환하고, 6절의 내보내기 검사 중 Node로 할 수 있는 부분만 한다.

## 3. 픽셀 정확성 검사

| ID | 검사 | 방법 | 통과 기준 |
| --- | --- | --- | --- |
| P1 | 확대 보간 | `javascript_tool`로 화면 캔버스의 `getComputedStyle(c).imageRendering`과 2D 컨텍스트의 `imageSmoothingEnabled`를 읽는다. 줌을 바꾸고 창 크기를 바꾼 뒤 다시 읽는다 | `pixelated`(또는 `crisp-edges`)이고 `false`가 유지된다 |
| P2 | 줌 배율 | 줌을 여러 번 바꾸며 디버그 훅의 줌 값을 읽는다 | 항상 정수 |
| P3 | 클릭 좌표 | 줌 8 이상에서 디버그 훅의 화소→화면 변환으로 (0,0), (31,31), (15,7) 화소 중심 좌표를 얻어 `computer`로 클릭한다 | 그 화소만 바뀐다(주변 8화소는 그대로) |
| P4 | 경계 클릭 | 두 가지를 모두 한다. ① 화소 경계에서 0.5화소 안쪽 지점을 클릭한다. ② 화면 캔버스를 캡처해 문서 화소 하나가 실제로 그려진 장치 화소 줄을 찾고, 그 첫 줄과 마지막 줄의 정수 CSS 좌표(실제 마우스가 놓이는 위치)를 클릭한다. 줌 1과 16, 배율 1과 `--force-dsf 1.25`에서 한다 | ①은 커서 미리보기가 가리킨 칸과 칠해진 칸이 같다. ②는 그 줄에 그려진 화소가 칠해진다(위·왼쪽 화소가 칠해지면 실패) |
| P5 | 대각선 획 | 펜(픽셀 퍼펙트 켬)으로 대각선을 끈다 | 셀에 반투명 화소가 없고 L자 모서리가 없다 |
| P6 | 실행 취소 단위 | 획 하나 → 실행 취소 1회 | 셀 해시가 획 전과 같다 |
| P7 | 소수 배율 확대 | `--force-dsf 1.25`(헤드리스) 또는 화면 배율 125% 환경에서 줌 16으로 한 줄씩 다른 색을 칠하고, 화면 캔버스의 장치 화소를 읽어 문서 각 행·열이 몇 장치 화소로 그려졌는지 센다 | 모든 행·열이 줌 값과 같은 장치 화소 수다 |

## 4. 참고 화풍 시나리오

`pixel-art-domain` 스킬의 `references/reference-style.md` 3절 "검증 시나리오" 9단계를 순서대로 실행한다. 각 단계의 "확인" 항목을 디버그 훅 값으로 판정한다. 시간이 오래 걸리는 그리기 단계(실루엣)는 디버그 훅 명령으로 준비해도 되지만, 펜·채우기·외곽선 도구는 최소 한 번씩 실제 마우스·단축키 조작으로 실행한다. 사용자가 실제로 쓰는 입력 경로를 거쳐야 좌표·단축키 결함이 드러나기 때문이다.

## 5. 사용성 검사

| ID | 검사 | 통과 기준 |
| --- | --- | --- |
| U1 | 단축키 | 명세의 단축키 표에 있는 키를 하나씩 눌러 도구·동작이 바뀐다. 입력창에 글자를 칠 때는 단축키가 동작하지 않는다 |
| U2 | 현재 상태 표시 | 현재 도구, 주 색·보조 색, 레이어, 프레임, 줌 배율이 화면에 보인다 |
| U3 | 커서 위치 표시 | 캔버스 위에서 화소 좌표가 표시된다 |
| U4 | 미리보기 | 재생 속도가 프레임 시간과 맞고, 배경색을 바꿀 수 있다 |
| U5 | 콘솔 | `read_console_messages`에 오류(error) 메시지가 없다 |
| U6 | 데이터 보존 | 새로 고침 전에 저장하지 않은 작업이 있으면 경고하거나 자동 저장한다 |

## 6. 내보내기 검사

1. 디버그 훅으로 PNG와 스프라이트 시트(PNG + JSON)를 base64로 받는다.
2. 파일로 저장한다.
   ```bash
   echo '<base64>' | base64 -d > _workspace/tmp/ux/sheet.png
   ```
   JSON은 Write 도구로 `_workspace/tmp/ux/sheet.json`에 저장한다.
3. 검사한다.
   ```bash
   node .claude/skills/pixel-ux-review/scripts/png-inspect.mjs _workspace/tmp/ux/sheet.png \
     --expect-size 192x32 --grid 32x32 --sheet-json _workspace/tmp/ux/sheet.json \
     --palette "#080808,#08f8f8,#c808f8,#f8f8f8,#c8c8d8,#181828,#f8e8c8,#f8d808"
   ```
   반투명 화소, 팔레트 밖 색, 색 보정 청크, JSON 좌표 오류가 없어야 한다.
4. 화면의 내보내기 대화상자로 실제 내려받은 파일도 한 번 검사한다. 디버그 훅 결과와 내려받은 파일은 서로 다른 경로(대화상자 → 파일 액션 → 내려받기)를 거치기 때문이다. 헤드리스 경로에서는 앵커 클릭을 가로채지 말고 Playwright 내려받기 이벤트로 저장한다. 앵커 가로채기는 파일 여러 개를 연달아 내려받을 때 일부를 놓친다.
   ```js
   const saved = [];
   page.on('download', (d) => saved.push(d.saveAs(`_workspace/tmp/ux/dl/${d.suggestedFilename()}`).then(() => d.suggestedFilename())));
   await page.getByRole('button', { name: '시트 내보내기' }).first().click();
   await page.locator('[data-dialog-button="ok"]').click();
   await page.waitForTimeout(1500);
   return await Promise.all(saved);
   ```
   저장한 파일을 3번과 같은 명령으로 검사하고, JSON `meta.image`가 내려받은 PNG 이름과 같은지 확인한다.

## 7. 정리

- 만든 탭을 닫는다. 직접 띄운 개발 서버만 종료한다(`kill $(cat _workspace/tmp/ux/dev-server.pid)`). 원래 떠 있던 서버는 그대로 둔다.
- 보고서를 `_workspace/03_reviewer_ux_report.md`에 쓴다.

```markdown
# 사용성 검토 결과
## 요약 (통과·실패·미확인 수, 게임용 도트 제작에 바로 쓸 수 있는지 판단과 이유)
## 픽셀 정확성 (P1~P7 표)
## 참고 화풍 시나리오 (단계별 결과)
## 사용성 (U1~U6 표)
## 내보내기 (png-inspect 출력 요약)
## 문제 목록 (심각도순: 재현 단계, 기대 결과, 실제 결과, 의심 파일)
```

## 8. 반환 형식

```json
{
  "browser_available": true,
  "mode": "chrome-extension",
  "report_path": "_workspace/03_reviewer_ux_report.md",
  "checks": [{ "id": "P3", "passed": true, "evidence": "(15,7) 클릭 후 getPixel=#08f8f8, 주변 8화소 투명 유지" }],
  "findings": [{ "severity": "major", "area": "render", "steps": "줌 8 → 창 크기 변경 → 확대 화면 확인", "expected": "화소 경계 선명", "actual": "보간되어 흐림", "suspected_files": ["src/render/canvas.ts"] }]
}
```

심각도 기준은 `editor-qa` 스킬 2절의 표와 같다.
