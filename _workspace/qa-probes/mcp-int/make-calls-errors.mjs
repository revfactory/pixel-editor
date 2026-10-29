// 통합 검증(개정 5): 훅이 거부·실패하는 호출의 오류 문구가 실시간·헤드리스에서 같은지 비교하기 위한 calls 파일
import { writeFileSync } from 'node:fs';
const [mode, out] = process.argv.slice(2);
const steps = [];
if (mode === 'live') steps.push({ label: '실시간 연결 대기', until: { tool: 'editor_status', args: {}, match: '"current":\\s*"live"', timeoutMs: 30000, intervalMs: 300 } });
else steps.push({ label: '헤드리스 고정', tool: 'editor_target', args: { mode: 'headless' } });
steps.push(
  { label: 'E01 새 문서', tool: 'doc_new', args: { width: 8, height: 8, name: 'qa-err', discard: true } },
  { label: 'E02 범례에 없는 문자', tool: 'draw_pixel_map', args: { rows: ['KZ'], legend: { K: '#080808' } }, expectError: true },
  { label: 'E03 문서 밖 격자', tool: 'draw_pixel_map', args: { rows: ['KK'], legend: { K: '#080808' }, x: 7 }, expectError: true },
  { label: 'E04 행 길이 다름', tool: 'draw_pixel_map', args: { rows: ['KK', 'K'], legend: { K: '#080808' } }, expectError: true },
  { label: 'E05 레이어 숨김', tool: 'layer_edit', args: { op: 'set_props', layer: 0, visible: false } },
  { label: 'E06 숨긴 레이어 격자', tool: 'draw_pixel_map', args: { rows: ['K'], legend: { K: '#080808' } }, expectError: true },
  { label: 'E07 숨긴 레이어 펜', tool: 'draw_stroke', args: { tool: 'pen', points: [{ x: 1, y: 1 }] } },
  { label: 'E08 마지막 레이어 삭제', tool: 'layer_edit', args: { op: 'remove' }, expectError: true },
  { label: 'E09 마지막 프레임 삭제', tool: 'frame_edit', args: { op: 'remove' }, expectError: true },
  { label: 'E10 되돌릴 기록 없음 아님', tool: 'edit_undo', args: { steps: 5 } },
  { label: 'E11 기록 없음', tool: 'edit_undo', args: {}, expectError: true },
  { label: 'E12 같은 색 교체', tool: 'effect_replace_color', args: { from: '#080808', to: '#080808' }, expectError: true },
  { label: 'E13 잘못된 프로젝트 텍스트', tool: 'project_open', args: { path: '_workspace/qa-probes/mcp-int/calls-sleep.json', discard: true }, expectError: true },
  { label: 'E14 끝 표시', tool: 'doc_rename', args: { name: 'qa-done' } },
);
writeFileSync(out, JSON.stringify(steps, null, 2));
