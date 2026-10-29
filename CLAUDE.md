# pixel-editor

게임 제작용 픽셀(도트) 에디터 프로젝트. 참고 화풍은 루트의 `314x680bb.webp`, `400x400bb-75.webp`다.

## 하네스: 픽셀 에디터 개발

**목표:** 참고 화풍(이중 외곽선 2등신 캐릭터, 달리기 동작)의 게임 도트를 만들 수 있는 브라우저용 픽셀 에디터와, Claude Code가 그 에디터의 모든 기능을 쓰게 하는 MCP 서버를 설계·구현·검증한다.

**호출 조건:** 픽셀 에디터의 설계, 구현, 기능 추가·변경(MCP 서버·도구 포함), 버그 수정, 검증, 이어서 진행, 재실행을 요청받으면 `pixel-editor-orchestrator` 스킬을 사용한다. 에디터 코드 한두 줄에 대한 단순 질문에는 직접 답해도 된다.

**변경 이력:**

| 날짜 | 변경 내용 | 대상 | 사유 |
| --- | --- | --- | --- |
| 2026-10-13 | Harness v2로 처음 구성 | 전체 | - |
| 2026-10-13 | 설계 시험 피드백 12건 반영: 같은 웨이브 import 금지와 reads 검사, `(브라우저)` 수용 기준, 검증 자료가 쓰는 기능은 MVP, 단축키 `code` 판정 등 | editor-design, validate-plan.mjs, pixel-art-domain, editor-qa, editor-build | 1회차 설계 시험에서 설계 담당이 보고한 모호점 |
| 2026-10-13 | 사용자 정의 에이전트 유형이 등록되기 전 세션을 위한 대체 실행 경로 추가 | 오케스트레이터, 워크플로, pending-waves.mjs | 정의를 만든 직후에는 유형을 찾지 못함 |
| 2026-10-13 | 설계 개정 시험 피드백 6건 반영(구현 전 개정 방식, CSS 이름도 계약 상수, stroke 순서 등), 통과 항목의 minor 지적 보존 | editor-design, record-build.mjs, 오케스트레이터 | 개정 모드·구현 스모크 시험 결과 |
| 2026-10-14 | 워크플로 입력을 항목 요약(id·title·owns·depends_on)으로 줄이고 에이전트가 계획 파일에서 전체 정의를 읽게 함 | 워크플로, pending-waves.mjs | 항목 전체를 넣으면 입력이 87KB로 커짐 |
| 2026-10-14 | 빌드 진행 뒤 개정할 때 수정 항목 배치·미완료 항목 이동 규칙 추가 | editor-design | 첫 구현 실행에서 계약 변경 요청 2건이 나와 개정 방식이 필요해짐 |
| 2026-10-14 | Chrome 확장 프로그램 없이 설치된 Chrome으로 검토하는 헤드리스 대체 경로(headless-run.mjs) 추가 | pixel-ux-review, pixel-ux-reviewer, 오케스트레이터 | 확장 프로그램 미연결로 브라우저 검토를 할 수 없었음 |
| 2026-10-14 | 개정 3 피드백 반영: 타입 오류를 고치는 항목은 첫 웨이브에, 빈 웨이브 금지, 조립 항목 의존 기준, 테스트 import도 reads에, Phaser 태그 없는 문서 안내 | editor-design, pixel-art-domain | 설계 개정 3에서 설계 담당이 보고한 모호점 |
| 2026-10-14 | 헤드리스 실행기에 실제 강제 배율(`--force-dsf`) 옵션, 소수 배율 확대 검사 P7, 내려받기 이벤트로 실제 내보낸 파일을 저장해 검사하는 절차 추가 | headless-run.mjs, pixel-ux-review, pixel-ux-reviewer, 오케스트레이터 | 화면 흉내(`--dpr`)로는 배율 125% 행 높이 결함을 재현하지 못했고, 앵커 가로채기로는 시트 PNG를 놓쳤음 |
| 2026-10-14 | 경계 클릭 검사에 정수 좌표(화소가 그려진 첫·마지막 장치 화소 줄) 클릭과 줌 1·소수 배율 조건 추가 | pixel-ux-review(P4), editor-qa(입력 → 화소 좌표 경계) | 화소 안쪽만 누르는 검사로는 캔버스 위치가 소수일 때 한 행 위가 칠해지는 결함(N5)을 놓쳤음 |
| 2026-10-28 | Claude Code용 MCP 서버 지원 추가: `pixel-mcp`(설계·구현 규칙, SDK 메모), `pixel-mcp-review`(MCP 검토 절차, `mcp-session.mjs`·`mcp-coverage.mjs`) 스킬 신설, UX 검토 담당에 MCP 검토 모드 추가, 설계자에 `pixel-mcp` 사전 로딩, 3단계에 MCP 검토 병렬 실행 | pixel-mcp, pixel-mcp-review, pixel-ux-reviewer, editor-architect, 오케스트레이터, editor-design, editor-build, editor-qa | 사용자가 Claude Code에서 에디터를 빠짐없이 쓰도록 MCP 추가를 요청(연결 방식: 헤드리스와 실시간 브라우저 연결 둘 다) |
| 2026-10-28 | 개정 5 설계 피드백 반영: MCP 시작 명령을 `node --import tsx` + `TSX_DISABLE_CACHE=1`로 변경, `tsx -e` 최상위 await 주의, WebSocket 재시도 콘솔 오류를 피하는 상태 경로 확인 방식, 계획 `module`에 `mcp` 허용 | pixel-mcp, sdk-notes, validate-plan.mjs, plan-schema | `npx tsx`가 매번 임시 폴더와 자식 프로세스를 만들고, 실패한 소켓 접속이 콘솔 오류(U5)로 남으며, 검사기가 `mcp` 모듈을 거부했음 |
| 2026-10-28 | 실시간 대상 규칙 2개(사람 획 도중 요청은 미룸, 훅·MCP 경로의 실패 시 대화상자 금지)와 MCP 검토 점검 L7·L8 추가 | pixel-mcp, pixel-mcp-review, pixel-ux-reviewer | 개정 5 통합 검증이 major N7(사람 획이 사라짐)·N8(모달과 틀린 시간 제한 오류)을 찾았으나 MCP 검토 점검표에는 해당 항목이 없었음 |
| 2026-10-28 | 고정 포트를 쓰는 수용 기준 실행 스크립트는 잠금으로 직렬화하도록 규칙 추가 | editor-design | 개정 6 확인 스크립트(r6-run.sh)가 5199 포트를 독점해 같은 웨이브의 병렬 항목 검증과 충돌할 수 있었음 |
| 2026-10-28 | 3단계 실시간 확인을 담당별 개발 서버·브리지 포트 쌍(5180·5199, 5280·5299, 5181·5198)으로 격리 | 오케스트레이터, pixel-mcp-review | 개정 6 재검증에서 세 담당이 5199를 함께 써 다른 담당의 탭이 자기 MCP 서버에 붙었음 |
