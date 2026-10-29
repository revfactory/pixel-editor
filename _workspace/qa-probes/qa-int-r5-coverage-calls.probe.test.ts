// 통합 검증(개정 5) 확인용(경계 B46): 커버리지 표가 액션·훅 함수에 연결한 도구가 실제로 그 액션·훅 함수를 부르는지 실행으로 본다.
// 헤드리스 대상을 감싸 도구 호출마다 불린 훅 함수와 run 액션 type을 기록한다.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, expect, it } from 'vitest';
import { mcpServerFactory } from '../../src/mcp/create-server';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { MCP_ACTION_COVERAGE, MCP_HOOK_COVERAGE } from '../../src/mcp/types';
import type { EditorTarget } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');
mkdirSync(TMP, { recursive: true });
const dir = mkdtempSync(path.join(TMP, 'qa-int-r5-cov-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// 파일 액션은 대화상자 대신 훅 데이터 함수로 실현한다(D24, D49). 표의 도구가 부르는 훅 함수
const FILE_ACTION_VIA: Record<string, string> = {
  'file.new': 'run:document.new',
  'file.open': 'loadProject',
  'file.save': 'saveProject',
  'file.exportPng': 'exportPng',
  'file.exportSheet': 'exportSheet',
  'palette.import': 'loadPalette',
  'palette.export': 'savePalette',
  'document.replace': 'loadProject',
};

it('표의 도구가 연결된 액션·훅 함수를 실제로 부른다', async () => {
  let current = '';
  const seen = new Map<string, Set<string>>();
  const note = (k: string) => { if (!seen.has(current)) seen.set(current, new Set()); seen.get(current)!.add(k); };
  // 대상 객체는 Object.freeze라 Proxy 대신 같은 모양의 새 객체로 감싼다
  const wrap = (t: EditorTarget): EditorTarget => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(t)) {
      out[k] = typeof v !== 'function' ? v : (...args: unknown[]) => {
        note(k);
        if (k === 'run') note('run:' + String((args[0] as { type: string }).type));
        return Reflect.apply(v, t, args);
      };
    }
    return out as unknown as EditorTarget;
  };
  const router = targetRouterApi.create({ bridge: null, createHeadless: () => wrap(headlessTargetApi.create()) });
  const server = mcpServerFactory.create({ router, files: mcpFilesApi.create(dir) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  const errors: string[] = [];
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    current = name;
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text?: string }> };
    if (r.isError) errors.push(`${name} ${JSON.stringify(args)} → ${r.content.map((c) => c.text).join(' ')}`);
  };
  await call('editor_status');
  await call('doc_new', { width: 8, height: 8, discard: true });
  await call('doc_rename', { name: 'cov' });
  await call('draw_pixel_map', { rows: ['KK', 'KK'], legend: { K: '#080808' }, x: 2, y: 2 });
  await call('edit_undo');
  await call('edit_redo');
  await call('notice_set', { op: 'show', text: 'hi' });
  await call('notice_set', { op: 'clear' });
  await call('autosave_resolve', { op: 'restore' });
  await call('autosave_resolve', { op: 'discard' });
  await call('draw_stroke', { tool: 'pen', points: [{ x: 0, y: 0 }] });
  await call('selection_edit', { op: 'set', x: 0, y: 0, width: 4, height: 4 });
  await call('selection_edit', { op: 'all' });
  await call('selection_edit', { op: 'delete' });
  await call('selection_edit', { op: 'clear' });
  await call('selection_edit', { op: 'move', dx: 1, dy: 0 });
  await call('effect_outline', { color: '#080808' });
  await call('draw_pixel_map', { rows: ['C'], legend: { C: '#08f8f8' }, x: 5, y: 5 });
  await call('effect_replace_color', { from: '#08f8f8', to: '#c808f8' });
  await call('color_set', { primary: '#080808', secondary: '#f8f8f8', swap: true });
  await call('tool_set', { tool: 'pen', brushSize: 2 });
  await call('layer_edit', { op: 'add' });
  await call('layer_edit', { op: 'set_props', layer: 1, name: 'b' });
  await call('layer_edit', { op: 'move', layer: 1, toIndex: 0 });
  await call('layer_edit', { op: 'select', layer: 1 });
  await call('layer_edit', { op: 'remove', layer: 0 });
  await call('frame_edit', { op: 'add' });
  await call('frame_edit', { op: 'duplicate' });
  await call('frame_edit', { op: 'move', frame: 2, to: 0 });
  await call('frame_edit', { op: 'select', frame: 0 });
  await call('frame_edit', { op: 'next' });
  await call('frame_edit', { op: 'prev' });
  await call('frame_edit', { op: 'set_duration', frame: 0, ms: 50 });
  await call('frame_edit', { op: 'remove', frame: 1 });
  await call('palette_edit', { op: 'add', color: '#123456' });
  await call('palette_edit', { op: 'update', index: 0, color: '#101010' });
  await call('palette_edit', { op: 'move', index: 0, to: 1 });
  await call('palette_edit', { op: 'remove', index: 1 });
  await call('palette_edit', { op: 'set', colors: ['#080808', '#f8f8f8'] });
  await call('view_set', { zoom: 16 });
  await call('view_set', { op: 'zoom_in' });
  await call('view_set', { op: 'zoom_out' });
  await call('view_set', { op: 'toggle_grid' });
  await call('onion_set', { enabled: true });
  await call('onion_set', { op: 'toggle' });
  await call('preview_set', { scale: 4 });
  await call('preview_set', { op: 'toggle_play' });
  await call('read_pixel_map');
  await call('pixel_read', { points: [{ x: 0, y: 0 }] });
  await call('pixel_read', { points: [{ x: 0, y: 0 }], source: 'composite' });
  await call('cel_inspect');
  await call('cel_inspect', { scope: 'document' });
  await call('view_image');
  await call('export_png', { path: 'a.png', overwrite: true });
  await call('export_png', { path: 'b.png', layer: 0, overwrite: true });
  await call('export_sheet', { path: 's.png', overwrite: true });
  await call('palette_save', { path: 'p.hex', overwrite: true });
  await call('palette_load', { path: 'p.hex' });
  await call('project_save', { path: 'x.pxe.json', overwrite: true });
  await call('project_open', { path: 'x.pxe.json', discard: true });
  const missing: string[] = [];
  for (const [action, cov] of Object.entries(MCP_ACTION_COVERAGE)) {
    if (!('tool' in cov)) continue;
    const want = FILE_ACTION_VIA[action] ?? 'run:' + action;
    if (!seen.get(cov.tool)?.has(want)) missing.push(`${action} → ${cov.tool} (기대 ${want}, 실제 ${[...(seen.get(cov.tool) ?? [])].join(',')})`);
  }
  for (const [fn, cov] of Object.entries(MCP_HOOK_COVERAGE)) {
    if (!('tool' in cov)) continue;
    if (!seen.get(cov.tool)?.has(fn)) missing.push(`hook ${fn} → ${cov.tool} (실제 ${[...(seen.get(cov.tool) ?? [])].join(',')})`);
  }
  console.error('ERRORS', JSON.stringify(errors, null, 1));
  console.error('MISSING', JSON.stringify(missing, null, 1));
  expect(missing).toEqual([]);
  await client.close();
});
