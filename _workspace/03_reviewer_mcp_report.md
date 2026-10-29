# MCP 검토 결과

검토일 2026-10-28. 검토 모드: MCP 검토(재검토, 개정 6 반영). 이전 보고서: `_workspace/tmp/r5-reports/03_reviewer_mcp_report.md`(개정 5, 통과 17개, minor 4건).

시나리오와 호출 목록은 새로 받은 `tools.json`의 도구 설명과 서버 안내문(`session.json`의 `instructions`)만 보고 다시 작성했다. `src/mcp/` 소스와 아키텍처 문서는 읽지 않았다(명세는 개정 5·6 절만 읽었다). 이전 문제 4건은 이전 호출 목록을 그대로 다시 실행해 먼저 확인했다.

## 요약

| 구분 | 결과 |
| --- | --- |
| 이전 문제 4건 | 해소 4, 재현 0 |
| 정적 점검 M1~M4 | 통과 4, 실패 0, 미확인 0 |
| 오류·경계 E1~E7 | 통과 7, 실패 0, 미확인 0 |
| 실시간 연결 L1~L8 | 통과 8, 실패 0, 미확인 0 |
| 헤드리스 시나리오 1~9단계 | 9단계 모두 확인 항목 통과 |
| 호출 수 | 시나리오 99회, 첫 시도에서 실패한 호출 0회 |
| 문제 | blocker 0, major 0, minor 1(신규) |

판단: Claude Code에서 에디터를 빠짐없이 쓸 수 있다. 개정 6에서 고친 사항(알림 문구가 그 호출의 것만 붙음, 실행 취소 결과에 활성 레이어·프레임·선택 영역 포함, 팔레트 중복 규칙 통일, 안내문 보강, 사람이 누르는 동안 쓰기 호출 대기, 대화상자 없는 실패 처리)이 모두 설명대로 동작한다. 도구 설명과 서버 안내문만으로 2등신 캐릭터, 이중 외곽선, 6프레임 달리기, 색 교체 변형, 시트 내보내기를 99회 호출로 끝냈고 첫 시도에서 실패한 호출이 없었다. 새로 찾은 문제는 minor 1건이다(선택 영역이 있을 때 펜이 칠하지 않아도 응답 문구가 그 원인을 말하지 않는다).

## 이전 문제 4건 재현 확인

이전 실행의 호출 목록(`scenario.json` 91회, `edges.json` 84회, `edges-undo.json`·`edges-undo2.json`, `edges-big.json`, `misc*.json`, `sweep.json`, `geom.json`, `clip.json`, `probe0.json`)을 새 서버에 그대로 다시 실행했다(결과 폴더 `v7-run1`, `v7-edges1`, `v7-edges-undo`, `v7-edges-undo2`, `v7-edges-big`, `v7-misc`, `v7-misc2`, `v7-sweep`, `v7-geom`, `v7-clip`, `v7-probe0`). 호출 목록에서 `expectError`를 붙이지 않은 호출 2개(`E1-격자가넘침`, `X-대상live`)가 실패로 표시되는 것은 이전 실행과 같으며 둘 다 오류가 정상이다.

| 이전 문제 | 재현 여부 | 근거 |
| --- | --- | --- |
| 1. 이전 호출의 알림이 다른 결과에 붙음 | 해소 | `scenario.json` 37~91단계(`frame_edit`, `selection_edit`, `draw_pixel_map`, `onion_set`, `preview_set`, `project_save`, `export_sheet`, `export_png`)의 `notice`가 모두 `null`이고 외곽선·색 교체 호출만 자기 알림("외곽선 92화소를 칠했습니다", "색 524화소를 바꿨습니다")을 가진다. `edges.json` 75~76단계에서 `palette_edit add`(중복)는 자기 알림 "이미 팔레트에 있는 색입니다", 바로 다음 `palette_edit set`은 `notice: null`이다. `notice_set show` 뒤의 `draw_stroke`·`export_png`·`view_set`도 `null`이고 `notice_set clear`는 `null`이다 |
| 2. 실행 취소 뒤 선택 영역·활성 레이어·프레임 | 해소(응답에 값이 추가됨, 되돌리지 않는 동작은 설계대로 유지) | 모든 `edit_undo`·`edit_redo` 응답에 `activeLayerIndex`, `activeFrame`, `selection`이 있다. 같은 호출 목록에서 선택 이동을 취소하면 `selection:{x:7,y:7,w:12,h:7}`(이동한 위치 그대로), 레이어 삭제를 취소하면 `activeLayerIndex:0`, 프레임 삭제를 취소하면 `activeFrame:0`으로 알려 준다. 서버 안내문에 "선택 영역·활성 레이어·프레임은 되돌리지 않으므로 결과의 selection·activeLayerIndex·activeFrame을 확인한다"가 있다. 셀 해시는 `edges-undo2.json`의 12개 쌍(대칭 펜, 선택 안 삭제·안쪽 외곽선·바깥 외곽선·색 교체·이동, 레이어 삭제, 프레임 삭제, 외곽선 두 프레임)에서 모두 취소 뒤 호출 전과 같다 |
| 3. `palette_edit set` 중복 색 | 해소 | `palette_edit set ['#080808','#080808','#ff0000']`이 `palette:['#080808','#ff0000']`, `skippedDuplicates:1`을 돌려준다. 대소문자·불투명 알파가 다른 표기도 같은 색으로 묶는다(`doc_new` palette `['#080808','#080808','#ff0000','#FF0000','#ff0000ff','#ff000080']` → 3색, `skippedDuplicates:3`). `palette_edit update`로 다른 칸에 있는 색을 넣으면 `changed:false`와 "이미 팔레트 0번에 있는 색이다(같은 색을 두 칸에 둘 수 없다)"를 돌려주고 팔레트는 그대로다 |
| 4. 안내문 보강 3가지 | 해소 | 서버 안내문(1,569자)에 "기본 팔레트 15색에 참고 화풍 8색이 이미 있다. summary.palette에 없는 색만 palette_edit로 더한다", "effect_replace_color는 문서를 직접 바꾸므로 원본 색 결과가 필요하면 먼저 export_sheet·project_save로 내보낸다", 권장 순서의 `view_image {frame:'all', maxSize: 1024, grid: false}`가 있다. `view_image`와 `effect_replace_color` 도구 설명에도 같은 내용이 있다. 기본 팔레트 15색에 8색이 모두 있음을 `editor_status`로 확인했다 |

## 정적 점검

실행: `mcp-session.mjs --list-only --out _workspace/tmp/mcp/v7-list`, `mcp-coverage.mjs --tools _workspace/tmp/mcp/v7-list/tools.json`.

| ID | 결과 | 근거 |
| --- | --- | --- |
| M1 stdio 시작 | 통과 | 종료 코드 0, `connectMs` 257(다른 세션 253~469), `server-stderr.log`는 안내 3줄(브리지 대기, 준비, 종료)뿐이고 예외 스택 없음. 이후 모든 세션이 프로토콜 오류 없이 동작해 stdout에 로그가 섞이지 않음 |
| M2 커버리지 | 통과 | 액션 55개 중 도구 54, 제외 1, 누락 0(98%). 훅 함수 19개 중 도구 18, 제외 1, 누락 0(95%). 오류 0건, 경고 0건 |
| M3 도구 정의 크기 | 통과 | 도구 31개(25~45 범위), `approxToolTokens` 11,237(기준 12,000 이하), `tools.json` 47,198바이트. 이전(11,103)보다 134토큰 늘어 기준까지 여유가 763토큰(6.4%)이다 |
| M4 설명 품질 | 통과 | 커버리지 경고 0건. 서버 안내문(1,569자, 상한 2,000자)에 좌표 기준, 색 형식, 레이어 번호 방향(0이 맨 아래), 대상(live·headless, 문서가 서로 다름, 결과의 `target`), 공동 편집 규칙, 실행 취소 범위, 기본 팔레트, 권장 순서가 모두 있음. 레이어 방향은 동작과 일치한다(위 레이어에 빨강, 아래 레이어에 파랑을 같은 화소에 칠하면 합성 결과가 빨강, 위치를 맞바꾸면 파랑) |

제외 항목 판단(`pixel-mcp` 제외 기준: 사람의 화면 포인터나 화면 좌표에만 의미가 있는 것):

| 제외 항목 | 사유 | 판단 |
| --- | --- | --- |
| `hover.set` | 캔버스 위 사람 포인터가 가리키는 화소(커서 미리보기) | 기준에 맞음 |
| `pixelToClient` | 사람 포인터로 누를 브라우저 클라이언트 좌표 | 기준에 맞음 |

표에서 가리키지 않는 도구 1개(`editor_target`)는 대상 전환 도구라 기능 표에 대응 항목이 없는 것이 맞다.

## 헤드리스 시나리오

호출 목록 `_workspace/tmp/mcp/scenario-v7.json`(99회, 생성기 `v7-gen-scenario.mjs`), 결과 `_workspace/tmp/mcp/v7-run2/session.json`, 이미지 `v7-run2/images/`. 종료 코드 0, 실패 0. 캐릭터는 이전과 다르게 새로 설계했다(흰 머리, 보라 스카프, 회색 장갑, 노란 벨트, 18×26 격자). 헤드리스는 `PXE_MCP_PORT=5399`, `PXE_MCP_TARGET=headless`로 띄워 다른 검토 담당의 브라우저 탭이 붙지 않게 했다.

| 단계 | 호출 | 확인 | 결과 |
| --- | --- | --- | --- |
| 1 새 문서 | `doc_new` 32×32 → `cel_inspect`, `pixel_read` | 투명 1,024, 불투명 0, (0,0)·(31,31)이 `#00000000` | 통과 |
| 2 팔레트 | `editor_status` → `palette_edit add '#08f8f8'` → `palette_save` hex·gpl → `palette_load` | 기본 15색에 8색이 모두 있어 추가하지 않음. 이미 있는 색 추가는 `changed:false`. 저장 뒤 불러오면 15색 순서·값이 같음 | 통과 |
| 3 몸 실루엣 | `draw_pixel_map` → 채우기 → 펜 → 직선 → 사각형 | 격자 304화소. 채우기가 임시 피부색 `#f8b898` 70화소를 `#f8e8c8` 70화소로 모두 바꾸고(남은 `#f8b898` 0), 실행 취소·다시 실행으로 해시 `ab707fc5`↔`2c0d1725`가 오감. 픽셀 퍼펙트 펜으로 계단 경로 6점을 긋자 (10,4),(11,5),(12,6),(13,6)만 칠해져 L자 모서리가 없음. 펜 취소 뒤 해시가 획 전과 같음(`2c0d1725`) | 통과 |
| 4 검은 외곽선 | `effect_outline` outside·4이웃·`#080808` | 86화소 추가. 새 화소는 모두 원래 투명했고(0건 위반) 실루엣과 상하좌우로 맞닿음(0건 위반), 다른 색으로 칠한 화소 0건 | 통과 |
| 5 시안 외곽선 | `effect_outline` `#08f8f8` | 78화소 추가. 같은 검증 위반 0건, 시안 화소 중 실루엣에 닿는 것 0건 | 통과 |
| 6 6프레임 | `frame_edit set_duration` → duplicate ×5, 프레임마다 선택 영역 지정·삭제 → `draw_pixel_map` 다리 → `effect_outline` 두 번 → 선택 해제 | 프레임 6개 모두 `duration` 100. 시트 6프레임의 이중 외곽선을 실루엣에서 다시 계산한 값과 비교해 불일치 0건(`rv-outline-check.mjs`). 어니언 스킨을 켜기 전후 프레임 2의 셀 해시 `4f79acf5` 동일 | 통과 |
| 7 미리보기 | `preview_set` background `#081818`, scale 2, playing → `view_image` frame all, background `#081818` | 상태 값이 설명대로 바뀜(헤드리스는 상태 값만). 이미지에서 화소 경계가 흐리지 않음 | 통과 |
| 8 색 교체 | `export_sheet`·`export_png`로 원본 내보내기 → `effect_replace_color` `#08f8f8`→`#c808f8` scope all | 시안 471화소가 0이 되고 마젠타가 108→579(+471). 다른 색 543·384·298·420·464·60은 그대로 | 통과 |
| 9 내보내기 | `project_save`, `export_sheet`(시안, 마젠타), `export_png` scale 4 | 아래 표 | 통과 |

내보내기 검사(`png-inspect.mjs --expect-size 192x32 --grid 32x32 --palette 8색`):

| 파일 | 크기 | 알파 | 색 | 시트 JSON | 판정 |
| --- | --- | --- | --- | --- | --- |
| `_workspace/tmp/mcp/out/v7-runner-cyan-sheet.png` | 192×32 | 투명 3,396, 불투명 2,748, 반투명 0 | 8개(전부 팔레트 안) | 프레임 6개 모두 PNG 안, `duration` 100, `meta.image`가 PNG 파일 이름과 같음 | 문제 없음 |
| `_workspace/tmp/mcp/out/v7-runner-magenta-sheet.png` | 192×32 | 반투명 0 | 7개(시안 없음, 마젠타 579) | 위와 같음 | 문제 없음 |
| `_workspace/tmp/mcp/out/v7-runner-cyan-f0-x4.png` | 128×128 | 반투명 0 | 8개 | `export_png` scale 4, 응답의 `width`·`height`가 원본×4 | 크기 일치 |

### 미리보기 이미지 관찰

- 몸 실루엣(`v7-run2/images/35-3-이미지-완성-1.png`, 512×512, 배율 16): 흰 머리, 살구색 얼굴, 검은 눈 2개와 입, 보라 스카프, 회색 장갑, 가슴 주머니, 노란 벨트, 남색 다리와 회색 신발을 알아볼 수 있다. 화소 경계가 선명하다. 기본으로 켜지는 격자선은 화소를 세는 데 도움이 되고 세부(눈, 입)를 가리지 않는다.
- 검은 외곽선(`41-4-후-이미지-1.png`)과 이중 외곽선(`45-5-후-이미지-1.png`): 안쪽 검정 1화소, 바깥 시안 1화소가 몸 둘레와 다리 사이에 끊김 없이 이어진다. 머리 위와 발 아래 외곽선이 캔버스 가장자리 안(1행, 30행)에 들어간다.
- 6프레임(`83-6-프레임전체-1.png`, 970×160, 배율 5, `maxSize` 1024, `grid:false`): 프레임 6개의 다리 자세가 서로 다르게 보이고 외곽선이 모두 완성돼 있다. 안내문대로 `maxSize: 1024`·`grid: false`로 받으면 눈·입까지 또렷하다. 이전 검토에서 지적한 흐려짐이 없다.
- 배경 `#081818`(`89-7-이미지-1.png`)과 색 교체 후(`97-8-후-이미지-1.png`): 같은 품질이다. 남색 옷은 어두운 배경과 대비가 낮지만 시안·마젠타 외곽선이 형태를 구분해 준다.

### 추측한 점(도구 설명만으로 정하기 어려웠던 점)

1. `read_pixel_map`의 범례 문자 종류: 설명에 "팔레트 i번 색은 i번째 문자"라고만 있어 문자가 A부터 이어진다고 읽었다. 실제 결과(인덱스 3→`D`, 5→`F`, 6→`G`)가 그랬다. 문자 종류는 설명에 없다.
2. 선택 영역이 있을 때 `effect_outline`: "선택 영역이 있으면 그 안만"을 선택 밖 불투명 화소도 이웃으로 보고 안쪽 칸만 칠하는 것으로 읽었다. 실제로 그랬다(선택 경계 위의 몸통 화소가 이웃으로 계산됨).
3. `draw_stroke`로 펜을 선택 영역 밖에 그을 때: 설명에 선택 영역이 펜에도 적용된다는 말이 없어 칠해진다고 읽었다. 실제로는 칠해지지 않는다(문제 목록 1번).
4. `frame_edit duplicate`가 만든 새 프레임이 활성이 되어 이어지는 `selection_edit`·`draw_pixel_map` 기본 대상이 되는 것은 설명("그 프레임 바로 뒤에 넣어 선택")대로 읽었고 맞았다.
5. 안내문의 "원본 색 결과가 필요하면 먼저 내보낸다"를 시안 시트 내보내기 → 색 교체 → 마젠타 시트 내보내기 순서로 읽었고 맞았다(이전에는 추측이었으나 이제 안내문에 있음).

## 오류·경계

호출 목록과 결과: `edges.json` 84회(`v7-edges1`), `edges-undo.json` 1차·`edges-undo2.json` 92회(`v7-edges-undo`, `v7-edges-undo2`), `edges-big.json` 27회(`v7-edges-big`), 새로 쓴 `edges-v7.json` 35회(`v7-edges-v7`, 개정 6 항목), `misc-v7.json` 10회(`v7-misc7`). `edges-undo.json`은 이전 검토에서 호출 순서가 맞지 않아 두 호출이 아무것도 바꾸지 않던 1차 시도라 그 두 단계(선택 안 외곽선·삭제)는 판정에 쓰지 않고 `edges-undo2.json` 기준으로 판정한다.

| ID | 결과 | 근거 |
| --- | --- | --- |
| E1 범위 밖·없는 값 | 통과 | `draw_stroke` (40,3): "x는 0~31, y는 0~31이어야 한다(문서 32×32)". 없는 레이어: "레이어 5가 없다. 있는 레이어(0이 맨 아래): 0 '레이어 1'(l1)". 없는 프레임: "프레임은 0~0이다(모두 1개)". 팔레트 인덱스 99: "팔레트 인덱스는 0~14이다". 격자가 문서 밖: "x 0~28, y 0~28에 놓을 수 있습니다". 행 길이 불일치, 범례에 없는 문자(위치 포함), `move`에 `toIndex` 누락(op별 필요한 값 목록 포함)도 고칠 방법이 문구에 있음. 오류 뒤 문서는 바뀌지 않음(`pixel_read` 확인). 스키마 위반은 `Too small: expected number to be >=1 at width`로 한계와 필드 이름이 나옴 |
| E2 잘못된 색 | 통과 | `red`, `#fff`를 `draw_stroke`·`color_set`·`draw_pixel_map`·`effect_outline`·`palette_edit`·`effect_replace_color`·`doc_new`에 넣으면 모두 "색은 '#rrggbb' 또는 '#rrggbbaa' 형식이다(예: '#08f8f8', 투명 '#00000000') at <필드>". `view_image`·`preview_set` 배경은 허용 값과 받은 값을 알려 줌 |
| E3 경로 제한 | 통과 | `../x.png`, `/tmp/x.png`, `_workspace/../../x.png`, `export_sheet`·`project_save`·`palette_save`·`project_open`·`palette_load`의 폴더 밖 경로가 모두 `isError`: "경로가 프로젝트 폴더 밖이다: ... 프로젝트 폴더 기준 상대 경로를 쓴다(예: exports/hero.png)". `ls`로 `~/Downloads`, `/tmp`, 프로젝트 루트, `/etc`에 시험 파일이 없음을 확인. 프로젝트 안의 심볼릭 링크(`out/link-etc` → `/etc`)를 거치는 경로도 "심볼릭 링크로 /private/etc을(를) 가리킨다"로 거부. 잘못된 확장자·빈 경로도 거부 |
| E4 덮어쓰기 보호 | 통과 | `export_png`, `export_sheet`, `project_save`, `palette_save` 모두 두 번째 호출이 `isError`("파일이 이미 있다: <경로>. 덮어쓰려면 overwrite: true로 다시 부른다"), `overwrite: true`면 성공 |
| E5 실행 취소 | 통과 | 셀 해시가 호출 전과 같아짐: `draw_pixel_map`, 펜, 채우기, 직선, 사각형(채움), 타원(채움), 지우개, 대칭 펜, 브러시 3 펜, `effect_outline`(안쪽·바깥쪽, 선택 영역 안), `effect_replace_color`(선택 영역 안), `selection_edit` move·delete, `draw_stroke` move, 레이어·프레임 삭제(그림 포함), 여러 프레임에 걸친 외곽선 한 호출. 팔레트 변경 5종, `palette_load`, 레이어·프레임 추가·속성·이동, `doc_rename`은 요약이 이전과 같아짐. 되돌리지 않는 값은 응답의 `selection`·`activeLayerIndex`·`activeFrame`으로 확인할 수 있음(이전 문제 2) |
| E6 읽기 상한 | 통과 | 256×256, 512×512 문서에서 인자 없는 `read_pixel_map`이 64×64만 읽고(4,613자) `truncatedFrom`과 나머지를 읽을 위치를 안내함. 가장 긴 응답은 `pixel_read` 256점의 8,651자로 20,000자 미만. `pixel_read` 257점은 "expected array to have <=256 items at points"로 거부. 서로 다른 색이 90개 이상인 영역은 "문자 89개로 나타낼 수 없습니다 ... 더 작은 영역으로 나눠 읽으세요"로 고칠 방법을 알려 줌 |
| E7 서버 유지 | 통과 | 모든 점검 세션의 마지막 `editor_status`가 성공. 세션 종료 뒤 남은 서버·브라우저 프로세스 없음 |

개정 6 항목 보조 확인(`edges-v7.json`, 모두 정상):

| 확인 | 결과 |
| --- | --- |
| `summary.autosave` | 헤드리스 `{bannerVisible:false, savedAt:null}` |
| 헤드리스에서 `autosave_resolve` | `isError`: "헤드리스 대상에는 자동 저장 기록이 없습니다" |
| 되돌리기 횟수 | `edit_undo steps:50`이 있는 만큼(9) 적용, 기록 0이면 `isError`와 `edit_redo` 안내, `edit_redo steps:50`은 있는 만큼(10) 적용 |
| `editor_target` | 탭이 없을 때 `live`·`live+transfer`는 `isError`이고 모드가 바뀌지 않음. 같은 대상으로 옮기려 하면 "이미 같은 대상이라 문서를 옮기지 않았다"를 알림 |
| 격자·선택·대칭 | `draw_pixel_map`은 선택 영역(0,0,2,2) 밖에도 칠하고 대칭을 무시함(설명대로). 펜은 대칭이 켜져 있으면 (10,14)와 (5,14)를 칠함 |

## 실시간 연결

개발 서버 `http://localhost:5180/`(메인이 띄운 것, 끄지 않음)과 기본 브리지 포트 5199를 썼다. 다른 검토 담당·통합 검증 담당이 5199를 쓰는 동안에는 `v7-wait-free.sh`(5199가 비고 5180 대상 브라우저 실행이 없을 때까지 3초 연속 확인)로 기다린 뒤 실행했다. 실행마다 상태 도구의 `status.live.tabs`로 연결된 탭을 확인했다. L1~L4(`v7-live1`), L5(`v7-live-l5a`, `v7-live-l5b`), L7(`v7-live-l7`), L8(`v7-live-l8`, `l8b`, `l8c`) 모두 점검 동안 탭이 하나만 연결됐다(L8은 새로 고침 전 탭 #1이 끊긴 뒤 새로 고친 탭 #2가 붙어 동시에 둘이 연결된 적은 없다). 브라우저 콘솔 오류·페이지 오류는 모든 실행에서 0건, 브라우저 대화상자(alert·confirm·prompt)는 0건이었다.

처음 한 L5 실행(`v7-live1`)에서는 내 탭(#1)이 닫힌 뒤 다른 검토 담당의 탭(#2)이 같은 포트에 붙어, live로 고정한 호출이 그 탭으로 갔다(`draw_pixel_map` `pixelsChanged:0`, `changed:false`라 그 탭의 문서는 바뀌지 않았다). 그 응답에는 `targetSwitched`("다른 브라우저 탭이 연결되어 이번 호출부터 그 탭의 문서를 고친다. 앞 탭의 문서와 다른 문서다 ...")가 붙었다. L5 판정은 이 실행이 아니라 짧은 브라우저 시나리오로 다시 한 `l5a`·`l5b`를 근거로 한다.

| ID | 결과 | 근거 |
| --- | --- | --- |
| L1 연결 | 통과 | `until`(`"current":"live"`)이 1,513ms에 통과(제한 20초). 상태 도구가 `tabs:[{id:1, pageUrl:"http://localhost:5180/", compatible:true, hookVersion:3}]`와 이유 "호환되는 브라우저 탭(http://localhost:5180/)이 연결되어 있어 그 탭의 문서를 실시간으로 고친다"를 보여 줌. `summary.autosave`도 `{bannerVisible:false, savedAt:null}`로 있음 |
| L2 Claude → 화면 | 통과 | MCP `draw_pixel_map`(3×3 테두리 8화소 `#c808f8`)과 `draw_stroke` 펜(5화소 `#08f8f8`), 알림 뒤 `draw_pixel_map` 1화소 `#f8d808`이 연결 0.54초 뒤 첫 표본의 `colorCounts`(`#c808f8:8`, `#08f8f8:5`, `#f8d808:1`)에 모두 나타남. 화면 스크린숏(`_workspace/tmp/ux/v7mcp-live-end.png`)에 테두리, 노란 점, 시안 선이 보임 |
| L3 화면 → Claude | 통과 | 브라우저가 8초에 펜으로 찍은 (0,0)이 시간표에서 `#08f8f8` 5→6으로 늘고(8,116ms), MCP `pixel_read`가 (0,0)=`#08f8f8`, `read_pixel_map` 첫 행 `I.........................`을 돌려줌 |
| L4 연결 표시 | 통과 | 스크린숏 오른쪽 아래에 시안색 "Claude 연결됨", 연결 직후 상태 표시줄에 "Claude Code(MCP)가 이 탭에 연결되었습니다. Claude가 고친 내용이 바로 보입니다."가 3ms 안에 뜸. MCP 세션이 끝나면 "Claude Code(MCP) 연결이 끊겼습니다. MCP 서버가 다시 뜨면 자동으로 연결합니다."로 바뀌고 표시가 사라짐(`v7mcp-l8-broken-mid.png`) |
| L5 끊김 처리 | 통과 | `l5a`: 탭이 닫힌 뒤 live로 고정한 상태의 `draw_pixel_map`·`read_pixel_map`이 `isError` "live 대상으로 쓸 브라우저 탭이 없다. npm run dev로 연 에디터 탭을 열거나 새로 고친 뒤 다시 부른다. 헤드리스 에디터를 쓰려면 editor_target {mode: 'auto'}로 바꾼다.", 상태 도구는 `current:null`과 같은 이유를 알림. `editor_target auto`로 돌아가면 헤드리스로 동작. `l5b`: auto 상태에서 탭이 닫힌 뒤 첫 호출이 헤드리스로 실행되고 결과에 `targetSwitched`("호환되는 브라우저 탭 연결이 없어져 이번 호출부터 서버 안의 헤드리스 에디터를 고친다. 헤드리스 문서는 탭의 문서와 다른 문서다 ...")가 붙음 |
| L6 포트 사용 중 | 통과 | 세션 A가 5199를 연 상태에서 세션 B를 띄움. B도 시작(`connectMs` 253, stderr에 한국어 안내문뿐이고 스택 없음), `editor_status`가 `listening:false`와 "MCP 브리지 포트 5199(127.0.0.1)를 열지 못했다. 이미 다른 프로그램이 이 포트를 쓰고 있다. 다른 Claude Code 세션의 pixel-editor MCP 서버가 쓰고 있을 수 있다 ... PXE_MCP_PORT ... 개발 서버(npm run dev)도 같은 PXE_MCP_PORT 값으로 띄워라"를 알림. 헤드리스 도구(`doc_new`, `draw_pixel_map`, `read_pixel_map`, `view_image`, `export_png`)는 모두 정상이고 `editor_target live`는 `isError`와 `auto` 복귀 안내 |
| L7 사람 획 도중 Claude 편집 | 통과 | 브라우저가 연결 2.0초에 `page.mouse.down()`으로 누르고 (2,2)~(14,2)를 끌며 8.0초까지 누른 상태에서 MCP `draw_pixel_map`(3×3 `#c808f8`)을 약 3.3초에 보냄. 호출은 4,963ms 기다린 뒤 성공했고, 셀에는 사람 획 13화소(`#080808`)와 Claude 9화소(`#c808f8`)가 모두 있음(`cel_inspect`). `edit_undo` 한 번에 Claude 화소만 지워지고 사람 획 13화소는 남음. 두 번째 시도는 10.0초에 누르고 22.5초까지 누름: 그동안 `editor_status`는 4ms에 답했고, 11.8초에 보낸 `draw_pixel_map`(`#08f8f8`)은 8,038ms 뒤 `isError` "사용자가 브라우저 탭에서 그리는 중(캔버스를 누른 채)이라 8초 동안 기다렸지만 끝나지 않아 실행하지 않았다. 잠시 뒤 같은 도구를 다시 부른다."를 돌려주고 시안 화소는 칠해지지 않았다. 사람의 두 번째 획 13화소는 모두 남았다. 손을 뗀 뒤 같은 호출이 4ms에 성공하고 `edit_undo`가 시안 화소만 지움. 사람의 획이 사라진 적 없음 |
| L8 대화상자를 부를 수 있는 도구 | 통과 | 실시간 대상에서 실패 조건으로 호출한 결과가 모두 1~5ms 안에 원인이 맞는 `isError`로 옴: 배너 없음에서 `autosave_resolve restore`·`discard`("자동 저장 복원 배너가 떠 있지 않아 복원·버리기할 기록이 없다(editor_status의 summary.autosave.bannerVisible이 false). 탭을 새로 고쳐 배너가 떴을 때만 쓴다."), 프로젝트 형식이 아닌 파일·깨진 JSON·없는 파일의 `project_open`("문서는 그대로다: ... JSON 형식이 아닙니다(...)"), 깨진 `.hex`의 `palette_load`("팔레트는 그대로다: 색을 하나도 읽지 못했습니다"), 저장 안 한 문서에서 `discard` 없는 `doc_new`. 자동 저장 기록의 안쪽 프로젝트 문자열을 깨뜨리고 탭을 새로 고쳐 배너를 띄운 뒤 `autosave_resolve restore`는 3ms에 `isError` "자동 저장 기록을 열 수 없습니다: 프로젝트 파일을 열 수 없습니다: JSON 형식이 아닙니다 ..."이고 배너(`bannerVisible:true`)가 남았으며, `discard`가 성공해 배너가 사라짐. 정상 기록은 `restore`가 5ms에 성공해 그림이 같게 복원됨. 모든 실행에서 DOM에 `[role=dialog]`·`dialog[open]`·`[data-dialog-button]` 요소가 한 번도 보이지 않았고 브라우저 대화상자 이벤트도 0건이며, 스크린숏(`v7mcp-l8-broken-banner.png`, `v7mcp-l8-broken-mid.png`)에 배너의 [복원]·[버리기] 버튼만 있고 모달이 없음. 시간 제한 오류("탭이 멈췄다")는 한 번도 나오지 않음 |

실행 기록: L1~L4 `live-v7.json`+`live-browser-v7.mjs`(`v7-live1`), L5 `live-v7-l5a.json`·`live-v7-l5b.json`+`live-browser-v7-short.mjs`, L7 `live-v7-l7.json`+`live-browser-v7-l7.mjs`(`v7-live-l7`), L8 `live-v7-l8.json`+`live-browser-v7-l8.mjs`(기록 없음 단계), `live-v7-l8b.json`·`live-v7-l8c.json`+`live-browser-v7-l8b.mjs`(깨진·정상 기록, `V7_MODE` 환경 변수), L6 `l6-a.json`+`l6-b.json`(`v7-l6a`, `v7-l6b`). 첫 L8 실행(`v7-live-l8`)의 배너 단계는 내가 자동 저장 기록 바깥 JSON까지 깨뜨려 탭이 기록을 읽지 않고 무시했기 때문에(배너가 뜨지 않음, 탭은 정상) 판정에 쓰지 않고, 안쪽 문자열만 깨뜨린 `l8b`로 다시 확인했다.

## 문제 목록

blocker·major는 없다. 새로 찾은 문제는 minor 1건이다. 의심 파일은 `src/mcp/` 파일 이름만 보고 추정한 것이다.

### 1. minor: 선택 영역이 있으면 펜이 칠하지 않는데 설명과 응답 문구가 그 원인을 말하지 않는다

- 호출: `doc_new {width:16, height:16}` → `tool_set {tool:'pen', symmetry:true}` → `selection_edit {op:'set', x:0, y:0, width:2, height:2}` → `draw_stroke {tool:'pen', points:[{x:10,y:12}], color:'#0000ff'}`(`misc-v7.json` 6단계).
- 기대 결과: 칠해지거나, 칠해지지 않으면 응답 문구에 "선택 영역 밖이라 칠하지 않았다"가 들어 있다. `draw_stroke` 설명이 선택 영역이 그리기 도구에도 적용된다고 알려 준다.
- 실제 결과: `changed:false`와 "문서가 바뀌지 않았습니다(숨긴 레이어, 범위 밖 좌표, 같은 색, 문서를 바꾸지 않는 도구 등)."만 돌려준다. 원인으로 든 항목에 선택 영역이 없다. `draw_stroke` 설명에도 없고, `selection_edit` 설명은 "효과 도구도 그 안만 바꾼다"만 말한다. 응답의 `selection:{x:0,y:0,w:2,h:2}`를 보면 짐작할 수 있지만 문구는 틀린 원인 목록만 준다. 선택 영역을 지정한 뒤 `selection_edit clear`를 잊고 그리기를 이어 가는 Claude가 원인을 찾느라 호출을 낭비할 수 있다. 같은 문구는 `draw_pixel_map`이 선택 영역을 무시하는 것과 달라 더 헷갈린다.
- 의심 파일(추정): `changed:false` 문구를 만드는 `src/mcp/tools-draw.ts`와 `draw_stroke` 설명이 있는 파일.

### 참고(결함이 아닌 사항)

- 도구 정의 크기가 기준(12,000토큰)의 93.6%다(11,237). 새 도구나 설명을 더하기 전에 도구 묶기를 검토해야 한다. 묶을 후보는 보기 상태를 바꾸는 `view_set`·`onion_set`·`preview_set`이다.
- `edit_undo`·`edit_redo` 도구 설명에는 응답의 `activeLayerIndex`·`activeFrame`·`selection`이 적혀 있지 않고 서버 안내문에만 있다. 안내문은 연결 때 Claude에 전달되므로 동작에는 문제가 없지만, 도구 설명에 한 구절 넣으면 안내문을 놓친 경우에도 알 수 있다.
- 실시간 탭이 둘 이상이면 가장 최근에 연결된 탭을 고친다. 탭이 바뀐 첫 호출은 그 탭에서 이미 실행되고, 같은 응답의 `targetSwitched`로 알린다(앞의 L5 처음 실행에서 확인). 명세(개정 6)대로의 동작이다. 사용자가 개발 서버 탭을 여러 개 열어 두면 Claude의 첫 쓰기가 의도하지 않은 탭에 들어갈 수 있어 `README`에 탭을 하나만 열라고 적으면 좋다.
- Claude Code가 `.mcp.json`을 읽어 서버를 띄우는 등록 과정 자체(`claude mcp list` 등)는 이 검토 범위에서 확인하지 않았다. `mcp-session.mjs`가 같은 명령(`node --import tsx src/mcp/server.ts`)을 stdio로 띄운 결과는 정상이다.

## 산출물 위치

- 호출 목록(새로 작성): `_workspace/tmp/mcp/scenario-v7.json`(생성기 `v7-gen-scenario.mjs`), `edges-v7.json`, `misc-v7.json`, `live-v7.json`, `live-v7-l5a.json`, `live-v7-l5b.json`, `live-v7-l7.json`, `live-v7-l8.json`, `live-v7-l8b.json`, `live-v7-l8c.json`
- 호출 목록(이전 것을 다시 실행): `scenario.json`, `edges.json`, `edges-undo.json`, `edges-undo2.json`, `edges-big.json`, `misc.json`, `misc2.json`, `sweep.json`, `geom.json`, `clip.json`, `probe0.json`, `l6-a.json`, `l6-b.json`
- 브라우저 시나리오: `live-browser-v7.mjs`, `live-browser-v7-short.mjs`, `live-browser-v7-l7.mjs`, `live-browser-v7-l8.mjs`, `live-browser-v7-l8b.mjs`, `v7-probe.mjs`
- 실행 결과: `_workspace/tmp/mcp/v7-list/`, `v7-run1/`(이전 시나리오 재실행), `v7-run2/`(새 시나리오), `v7-edges1/`, `v7-edges-undo/`, `v7-edges-undo2/`, `v7-edges-big/`, `v7-edges-v7/`, `v7-misc*/`, `v7-sweep/`, `v7-geom/`, `v7-clip/`, `v7-probe0/`, `v7-live1/`, `v7-live-l5a/`, `v7-live-l5b/`, `v7-live-l7/`, `v7-live-l8/`, `v7-live-l8b/`, `v7-live-l8c/`, `v7-l6a/`, `v7-l6b/`
- 판정 보조 스크립트와 실행기: `v7-notices.mjs`, `v7-step45.mjs`, `v7-wait-free.sh`, `v7-live-run.sh`, `v7-run-l5.sh`, `v7-run-l8bc.sh`, `v7-run-l6.sh`(이전 `rv-outline-check.mjs` 재사용)
- 내보낸 파일: `_workspace/tmp/mcp/out/`(이전 실행의 내보낸 파일은 `out-r5/`로 옮겨 두었다)
- 브라우저 스크린숏: `_workspace/tmp/ux/v7mcp-live-connected.png`, `v7mcp-live-end.png`, `v7mcp-l7-after-A.png`, `v7mcp-l7-during-B.png`, `v7mcp-l7-end.png`, `v7mcp-l8-phase1.png`, `v7mcp-l8-banner.png`, `v7mcp-l8-broken-banner.png`, `v7mcp-l8-broken-mid.png`, `v7mcp-l8-broken-end.png`, `v7mcp-l8-legit-banner.png`, `v7mcp-l8-legit-mid.png`, `v7mcp-l8-legit-end.png`
