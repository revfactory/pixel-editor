// 통합 검증(개정 5): 같은 도구 호출 순서를 실시간 대상과 헤드리스 대상에서 실행해 결과를 비교하기 위한 calls 파일을 만든다.
// 사용법: node make-calls.mjs <live|headless> <출력 calls.json> <파일 출력 폴더(프로젝트 기준 상대)>
import { writeFileSync } from 'node:fs';
const [mode, out, dir] = process.argv.slice(2);
const p = (n) => `${dir}/${n}`;
const steps = [];
if (mode === 'live') {
  steps.push({ label: '실시간 연결 대기', until: { tool: 'editor_status', args: {}, match: '"current":\\s*"live"', timeoutMs: 30000, intervalMs: 500 } });
} else {
  steps.push({ label: '헤드리스 고정', tool: 'editor_target', args: { mode: 'headless' } });
}
steps.push(
  { label: 'S01 새 문서', tool: 'doc_new', args: { width: 16, height: 16, name: 'qa', discard: true } },
  { label: 'S02 팔레트 추가', tool: 'palette_edit', args: { op: 'add', color: '#c808f8' } },
  { label: 'S03 격자 그리기', tool: 'draw_pixel_map', args: { rows: ['.KK.', 'KWWK', 'KWWK', '.KK.'], legend: { K: '#080808', W: '#f8f8f8', '.': null }, x: 3, y: 2 } },
  { label: 'S04 펜 옵션', tool: 'tool_set', args: { tool: 'pen', brushSize: 2, pixelPerfect: true } },
  { label: 'S05 펜 획', tool: 'draw_stroke', args: { tool: 'pen', points: [{ x: 0, y: 15 }, { x: 4, y: 11 }, { x: 9, y: 13 }], color: '#08f8f8' } },
  { label: 'S06 사각형 채움', tool: 'tool_set', args: { tool: 'rect', shapeFilled: true } },
  { label: 'S07 사각형', tool: 'draw_stroke', args: { tool: 'rect', points: [{ x: 10, y: 1 }, { x: 14, y: 5 }], color: '#c808f8' } },
  { label: 'S08 대칭 펜', tool: 'tool_set', args: { tool: 'pen', brushSize: 1, pixelPerfect: false, symmetry: true, symmetryAxis2: null } },
  { label: 'S09 대칭 획', tool: 'draw_stroke', args: { tool: 'pen', points: [{ x: 1, y: 8 }, { x: 3, y: 9 }], color: '#f8f8f8' } },
  { label: 'S10 대칭 끄기', tool: 'tool_set', args: { symmetry: false } },
  { label: 'S11 채우기 전역', tool: 'tool_set', args: { tool: 'fill', fillMode: 'contiguous' } },
  { label: 'S12 채우기', tool: 'draw_stroke', args: { tool: 'fill', points: [{ x: 4, y: 3 }], color: '#f8c808' } },
  { label: 'S13 외곽선', tool: 'effect_outline', args: { placement: 'outside', neighbors: 4, color: '#080808', scope: 'cel' } },
  { label: 'S14 색 교체', tool: 'effect_replace_color', args: { from: '#c808f8', to: '#08f8f8', scope: 'all' } },
  { label: 'S15 레이어 추가', tool: 'layer_edit', args: { op: 'add' } },
  { label: 'S16 레이어 속성', tool: 'layer_edit', args: { op: 'set_props', layer: 1, name: 'top', opacity: 0.5 } },
  { label: 'S17 위 레이어 그리기', tool: 'draw_pixel_map', args: { rows: ['RR', 'RR'], legend: { R: '#f80808' }, x: 7, y: 7, layer: 1 } },
  { label: 'S18 프레임 복제', tool: 'frame_edit', args: { op: 'duplicate' } },
  { label: 'S19 프레임 시간', tool: 'frame_edit', args: { op: 'set_duration', frame: 1, ms: 120 } },
  { label: 'S20 아래 레이어 선택 영역', tool: 'selection_edit', args: { op: 'set', x: 2, y: 1, width: 6, height: 6 } },
  { label: 'S21 활성 레이어 0', tool: 'layer_edit', args: { op: 'select', layer: 0 } },
  { label: 'S22 선택 이동', tool: 'selection_edit', args: { op: 'move', dx: 1, dy: 2 } },
  { label: 'S23 선택 해제', tool: 'selection_edit', args: { op: 'clear' } },
  { label: 'S24 보기', tool: 'view_set', args: { op: 'set', zoom: 8, showGrid: true } },
  { label: 'S25 어니언', tool: 'onion_set', args: { op: 'set', enabled: true, before: 1, after: 0, opacity: 0.4 } },
  { label: 'S26 미리보기', tool: 'preview_set', args: { op: 'set', background: '#081818', scale: 2 } },
  { label: 'S27 실행 취소', tool: 'edit_undo', args: { steps: 2 } },
  { label: 'S28 다시 실행', tool: 'edit_redo', args: { steps: 2 } },
  { label: 'S29 합성 읽기 f0', tool: 'read_pixel_map', args: { source: 'composite', frame: 0 } },
  { label: 'S30 합성 읽기 f1', tool: 'read_pixel_map', args: { source: 'composite', frame: 1 } },
  { label: 'S31 셀 읽기 L1', tool: 'read_pixel_map', args: { layer: 1, frame: 1 } },
  { label: 'S32 문서 검사', tool: 'cel_inspect', args: { scope: 'document' } },
  { label: 'S33 셀 검사', tool: 'cel_inspect', args: { layer: 0, frame: 1 } },
  { label: 'S34 점 읽기', tool: 'pixel_read', args: { points: [{ x: 0, y: 0 }, { x: 4, y: 5 }, { x: 8, y: 8 }], source: 'composite' } },
  { label: 'S35 미리보기 이미지', tool: 'view_image', args: { frame: 'all', background: '#081818' } },
  { label: 'S36 PNG', tool: 'export_png', args: { path: p('f1.png'), scale: 2, frame: 1, overwrite: true } },
  { label: 'S37 레이어 PNG', tool: 'export_png', args: { path: p('l1.png'), layer: 1, frame: 0, overwrite: true } },
  { label: 'S38 시트', tool: 'export_sheet', args: { path: p('sheet.png'), scale: 1, layout: 'grid', columns: 2, padding: 1, overwrite: true } },
  { label: 'S39 팔레트 gpl', tool: 'palette_save', args: { path: p('pal.gpl'), overwrite: true } },
  { label: 'S40 프로젝트 저장', tool: 'project_save', args: { path: p('proj.pxe.json'), overwrite: true } },
  { label: 'S41 팔레트 hex', tool: 'palette_save', args: { path: p('pal.hex'), overwrite: true } },
  { label: 'S42 팔레트 불러오기', tool: 'palette_load', args: { path: p('pal.hex') } },
  { label: 'S43 프로젝트 열기(dirty 없음)', tool: 'project_open', args: { path: p('proj.pxe.json'), discard: true } },
  { label: 'S44 열기 뒤 합성', tool: 'read_pixel_map', args: { source: 'composite', frame: 1 } },
  { label: 'S45 루트 밖 거부', tool: 'export_png', args: { path: '../qa-outside.png' }, expectError: true },
  { label: 'S46 상태', tool: 'editor_status', args: {} },
  { label: 'S47 끝 표시', tool: 'doc_rename', args: { name: 'qa-done' } },
);
writeFileSync(out, JSON.stringify(steps, null, 2));
console.log(`${steps.length} steps -> ${out}`);
