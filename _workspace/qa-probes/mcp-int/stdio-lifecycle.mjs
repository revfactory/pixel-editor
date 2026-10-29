// 통합 검증(개정 5): stdout 순수성, stdin 닫힘 뒤 종료·포트 해제, 포트 사용 중 동작을 실제 프로세스로 확인한다.
import { spawn } from 'node:child_process';
import net from 'node:net';
const PORT = 5197;
const env = { ...process.env, TSX_DISABLE_CACHE: '1', PXE_MCP_PORT: String(PORT) };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const portOpen = (p) => new Promise((res) => { const s = net.connect(p, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); });
function start() {
  const t0 = Date.now();
  const child = spawn('node', ['--import', 'tsx', 'src/mcp/server.ts'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = []; const err = [];
  child.stdout.on('data', (d) => out.push(String(d)));
  child.stderr.on('data', (d) => err.push(String(d)));
  return { child, out, err, t0 };
}
function rpc(child, msg) { child.stdin.write(JSON.stringify(msg) + '\n'); }
const result = {};
// 1) 시작 → initialize → tools/call editor_status → stdin 닫기
{
  const s = start();
  rpc(s.child, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'qa', version: '1' } } });
  await wait(1500);
  rpc(s.child, { jsonrpc: '2.0', method: 'notifications/initialized' });
  rpc(s.child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'draw_pixel_map', arguments: { rows: ['K'], legend: { K: '#080808' } } } });
  await wait(800);
  result.portWhileRunning = await portOpen(PORT);
  const exited = new Promise((r) => s.child.once('exit', (code) => r({ code, ms: Date.now() - tClose })));
  const tClose = Date.now();
  s.child.stdin.end();
  result.exit = await Promise.race([exited, wait(5000).then(() => 'timeout')]);
  result.portAfterExit = await portOpen(PORT);
  const lines = s.out.join('').split('\n').filter(Boolean);
  result.stdoutLines = lines.length;
  result.stdoutNonJson = lines.filter((l) => { try { const j = JSON.parse(l); return j.jsonrpc !== '2.0'; } catch { return true; } });
  result.stderr = s.err.join('').trim().split('\n');
}
// 2) 포트 사용 중: 다른 프로그램이 같은 포트를 잡고 있으면 헤드리스로 계속하고 이유를 알린다
{
  const blocker = net.createServer().listen(PORT, '127.0.0.1');
  await new Promise((r) => blocker.once('listening', r));
  const s = start();
  rpc(s.child, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'qa', version: '1' } } });
  await wait(1500);
  rpc(s.child, { jsonrpc: '2.0', method: 'notifications/initialized' });
  rpc(s.child, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'editor_status', arguments: {} } });
  await wait(800);
  const res = s.out.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === 3);
  const sc = res?.result?.structuredContent;
  result.busy = { isError: res?.result?.isError ?? false, current: sc?.status?.current, listening: sc?.status?.live?.listening, reason: sc?.status?.reason };
  const exited = new Promise((r) => s.child.once('exit', (code) => r(code)));
  s.child.stdin.end();
  result.busyExit = await Promise.race([exited, wait(5000).then(() => 'timeout')]);
  blocker.close();
}
console.log(JSON.stringify(result, null, 2));
