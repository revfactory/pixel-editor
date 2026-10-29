// 통합 검증(개정 5): 가짜 브리지 서버. 실제 브라우저 탭의 브리지 클라이언트가 허용 목록 밖 함수·형식이 틀린 요청을 거부하는지 본다.
// 사용법: node fake-bridge.mjs <포트> <결과 json 경로>
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';
const port = Number(process.argv[2]);
const out = process.argv[3];
const srv = http.createServer((req, res) => {
  if (req.url === '/__pxe_mcp/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ name: 'pixel-editor-mcp', hookVersion: 2 })); return; }
  res.writeHead(404); res.end();
});
const wss = new WebSocketServer({ server: srv });
const result = { origin: null, hello: null, responses: {} };
const REQS = [
  { id: 1, method: 'constructor', params: [] },
  { id: 2, method: '__proto__', params: [] },
  { id: 3, method: 'pixelToClient', params: [0, 0] },
  { id: 4, method: 'toString', params: [] },
  { id: 5, method: 'version', params: [] },
  { id: 6, method: 'summary', params: 'not-array' },
  { id: 7, method: 'run', params: [{ type: 'file.open' }] },
  { id: 8, method: 'getPixel', params: [0, 0, null] },
  { id: 9, method: 'colorCounts', params: [null] },
  { id: 10, method: 'hasOwnProperty', params: ['run'] },
  { id: 11, method: 'eval', params: ['1+1'] },
];
wss.on('connection', (ws, req) => {
  result.origin = req.headers.origin ?? null;
  ws.on('message', (data) => {
    const m = JSON.parse(String(data));
    if (m.kind === 'hello') {
      result.hello = m;
      for (const r of REQS) ws.send(JSON.stringify({ kind: 'request', ...r }));
      // 형식이 틀린 메시지(답하지 않아야 한다)
      ws.send('not json');
      ws.send(JSON.stringify({ kind: 'request', id: 'x', method: 'summary', params: [] }));
      return;
    }
    if (m.kind === 'response') result.responses[m.id] = m.ok ? { ok: true, result: typeof m.result === 'object' ? '(object)' : m.result } : { ok: false, error: m.error };
  });
});
srv.listen(port, '127.0.0.1');
setTimeout(() => { writeFileSync(out, JSON.stringify(result, null, 2)); wss.clients.forEach((c) => c.terminate()); srv.close(); process.exit(0); }, 12000);
