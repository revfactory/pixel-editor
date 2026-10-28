# core-fill-outline 항목 검증(1회차, 스모크 시험) — 검증 담당 보고 요약

- 판정: pass. 수용 기준 13개 모두 근거 있음, blocker·major 0건, minor 2건
- 직접 실행: check-module.mjs(소유 파일 오류 0건, 테스트 35/35 통과), tsc 전체 오류 없음
- 확인용 테스트: `_workspace/qa-probes/core-fill-outline.probe.test.ts` 10개 통과. 무작위 격자 3000개에서 소스와 다른 방식(큐 BFS, 전수 조사)의 기준 구현과 버퍼·dirty·painted·count·clipped 일치(clipped>0 표본 717회, 캔버스 밖으로 걸친 clip 1871회). 512×512 단색·뱀 모양 통로 채우기 예외 없음
- 구현 담당이 고른 해석 3가지: 모두 계약·소비자와 맞음
- 소비자 쪽 전달 사항: core-actions의 "from과 to가 같으면 ok false" 기준은 effects.ts가 replaceColor 호출 전에 from·to를 직접 비교해야 만족한다
- minor 1: outline.ts:121 — 계약 변경 필요. 선택 영역이 있으면(전체 선택 포함) clipped가 항상 0이라 잘림 경고가 나오지 않는다
- minor 2: fill.ts:45 — 계약 밖 색 값(r=300 등)이 들어오면 연속 채우기가 끝나지 않는다. 현재 소비자는 정수 색만 넘긴다
