# 결함 수정 2회차

- 날짜: 2026-10-14
- 대상: 1회차 수정 뒤 통합 재검증에서 새로 찾은 major N5와, 같은 계약 주석 문제인 minor N6
- 처리 경로: `CanvasMetrics` 계약 주석을 바꿔야 고칠 수 있어 설계 개정 4를 거쳐 구현 워크플로(4회차, `wf_1ba832f6-484`)로 고쳤다.

## 수정 내용

| 문제 | 심각도 | 담당 항목 | 수정 파일 |
| --- | --- | --- | --- |
| N5: 캔버스 위치가 소수 CSS 화소일 때, 문서 화소가 그려진 첫 장치 화소 줄을 정수 좌표로 누르면 위(또는 왼쪽) 화소가 칠해진다. 배율 1, 줌 1에서는 모든 클릭이 한 행 위를 칠했다 | major | fix-canvas-pointer-mapping(개정 4에서 추가) | `src/render/renderer.ts`, `src/render/viewport.ts`, `src/render/pointer-mapping.test.ts` |
| N6: `Renderer.syncSize` 계약 주석이 구현(가장자리별 반올림)과 다르다 | minor | 설계 개정 4 | `src/render/types.ts`(주석) |

### 설계 개정 4

- `src/render/types.ts`에 상수 `LAYOUT_UNITS_PER_DEVICE_PX = 64`를 더했다. 장치 화소 경계는 `E(c) = round(round(c × dpr × 64) / 64)`로 구한다.
- `CanvasMetrics`는 필드를 그대로 두고 뜻만 바꿨다. `left = E(rect.left) / dpr`, `cssWidth = (E(rect.right) − E(rect.left)) / dpr`이고 세로도 같다. 필드를 더하면 통과한 항목의 테스트 8개가 타입 오류를 내기 때문이다.
- `syncSize`, `metrics`, `clientToPixel`, `pixelToClient`, `zoomAt`의 주석을 같은 식에 맞췄다.
- 계획은 plan_revision 4, 웨이브 9개, 항목 29개가 되었다. `validate-plan.mjs` 통과, 타입 검사 오류 0건.

### 구현 담당 보고 요약

- `renderer.ts`에 순수 함수 `canvasMetricsFor(rect, bufferWidth, bufferHeight, dpr)`를 두고 `metrics()`가 이 함수 결과를 돌려준다.
- `viewport.ts`의 `clientToDevice`가 장치 좌표를 `Math.round(d × 64) / 64`로 맞춘 뒤 floor한다. `clientToPixel`과 `zoomAt`이 함께 쓴다.
- 소비자 파일(`canvas-input.ts`, `debug/hook.ts`, `main.ts`)과 기존 테스트 파일은 고치지 않았다.
- 새 테스트 12개(실측 캔버스 6가지 × 줌 16·1의 모든 장치 화소 줄, 검사 27,840건 포함). 잘못된 구현을 흉내 낸 변이 8개를 모두 잡는다.

### 항목 검증(qa-inspector) 결과

- 수용 기준 16개 모두 통과, 판정 pass, 수정 반복 0회. 웨이브 게이트 R4-W1 통과.
- 브라우저: `r4-pointer-sweep.mjs`를 `--dpr 1`과 `--force-dsf` 1·1.25·1.5·1.75·2로 실행해 여섯 결과 모두 불일치 0, 클릭 44개 모두 정상, 콘솔·페이지 오류 0건이었다. 이전 QA 시나리오(`qa-int-r1-sweep`, `qa-int-r1-sweep-zoom`, `edgeclick`, `edgeclick-z1`, `qa-int-core`, `qa-int-clicks`)도 모두 통과했다. 줌 1에서 행 20을 누르면 행 20이 칠해진다.
- minor 1건: `metrics()`가 넘기는 dpr의 출처를 단위 테스트가 확인하지 않는다. `currentDpr()`를 1로 바꾼 변이가 단위 테스트를 통과한다. 브라우저 검사(`--force-dsf`)는 이 회귀를 잡는다.

## 전체 검사(`verify.mjs`)

- 타입 검사: 통과(오류 0건)
- 테스트: 33개 파일, 994개 통과
- 빌드: 통과

## 수정 뒤 UX 시나리오 재실행(메인)

UX 검토 담당이 쓴 시나리오 8개(`sA_dprfix`, `sB`~`sG`, `sDL`)를 5180 서버에서 `--dpr 1`과 `--force-dsf 1.25`로 다시 실행했다. 결과는 `_workspace/tmp/ux/r2/`에 있다.

- 16번 실행 모두 시나리오 예외 0건, 콘솔 오류 0건, 페이지 오류 0건이었다.
- 픽셀 정확성: P1(보간 없음), P2(정수 줌), P3((0,0)·(31,31)·(15,7)만 칠해짐, 이웃 변화 0), P4(네 모서리 모두 (20,20)), P5(반투명 0, L자 모서리 0), P6(실행 취소 1회로 해시 복원)이 두 배율 모두 통과했다.
- 참고 화풍 시나리오(`sC`): 새 문서, 팔레트 왕복, 채우기 189화소, 검정 외곽선 93화소(예상 집합과 같음), 시안 외곽선 85화소(실루엣과 닿는 시안 0)가 첫 검토와 같다.
- 단축키(`sD`), 자동 저장 복원(`sF`), 실제 내려받기(`sDL`)도 첫 검토와 같은 결과다. `sG`의 커서 미리보기 색은 이미 기록된 minor(사각 선택·스포이트 커서가 주 색으로 보임) 그대로다.

4단계는 최대 2회라 여기서 마친다. 남은 문제는 모두 minor다.
