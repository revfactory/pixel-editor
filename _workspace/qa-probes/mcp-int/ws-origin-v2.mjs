// 통합 검증(개정 6): 실제 브리지 서버에 Origin을 바꿔 접속하고, 개정 5 탭(hookVersion 2)으로 hello를 보낸다
import { WebSocket } from 'ws';
const port = Number(process.argv[2]);
const tryOrigin = (origin) => new Promise((res) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`, origin === undefined ? {} : { origin });
  ws.on('open', () => { res({ origin, opened: true, ws }); });
  ws.on('unexpected-response', (_req, r) => res({ origin, opened: false, status: r.statusCode }));
  ws.on('error', (e) => res({ origin, opened: false, error: e.message }));
});
await new Promise((r) => setTimeout(r, 800));
const out = [];
for (const o of [undefined, 'http://evil.example', 'https://localhost:5181', 'http://localhost.evil.example:80', 'http://127.0.0.1:5181', 'http://localhost:5181']) {
  const r = await tryOrigin(o);
  out.push({ origin: o ?? '(없음)', opened: r.opened, status: r.status, error: r.error });
  if (r.opened && o === 'http://localhost:5181') {
    r.ws.send(JSON.stringify({ kind: 'hello', hookVersion: 2, pageUrl: "http://localhost:5181/rev5-tab" }));
    r.ws.on('message', (d) => out.push({ gotRequestFromServer: String(d).slice(0, 120) }));
    await new Promise((res) => setTimeout(res, 4000));
    r.ws.close();
  } else if (r.opened) r.ws.close();
}
console.log(JSON.stringify(out, null, 1));
