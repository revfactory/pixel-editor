// MCP 브리지 서버: npm run dev로 연 브라우저 에디터 탭(src/debug/bridge-client.ts)이 접속하는 127.0.0.1 전용 포트.
// HTTP 서버 하나가 상태 경로(GET BRIDGE_HEALTH_PATH)와 WebSocket 업그레이드를 함께 받는다.
// 탭은 접속 직후 hello를 보내 등록되고, 서버는 도구 호출을 BridgeRequest로 보내 같은 id의 BridgeResponse를 기다린다.
// stdout은 MCP 프로토콜 전용이라 이 파일의 로그는 opts.log(기본 console.error)로만 쓴다.
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import { BRIDGE_DEFAULT_PORT, BRIDGE_HEALTH_PATH, BRIDGE_HOST, BRIDGE_PORT_ENV, PXE_HOOK_VERSION } from '../debug/types';
import type { BridgeClientMessage, BridgeMethod, BridgeRequest, BridgeResponse, PxeDebugApi } from '../debug/types';
import { BRIDGE_ALLOWED_ORIGIN_PATTERN, BRIDGE_REQUEST_TIMEOUT_MS } from './types';
import type { BridgeHealth, BridgeServer, BridgeServerApi, BridgeServerOptions, EditorTarget, LiveTab } from './types';

/** 접속 뒤 hello를 기다리는 시간. 브리지 클라이언트가 아닌 접속이 연결을 붙잡고 있지 못하게 한다 */
export const BRIDGE_HELLO_TIMEOUT_MS = 5000;

/** 탭 응답 하나의 최대 크기. 큰 문서의 시트 PNG base64가 들어올 수 있어 넉넉히 잡는다 */
const MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;

const ALLOWED_ORIGIN = new RegExp(BRIDGE_ALLOWED_ORIGIN_PATTERN);

const HEALTH: BridgeHealth = { name: 'pixel-editor-mcp', hookVersion: PXE_HOOK_VERSION };

/** 훅 함수 K의 결과(Promise를 벗긴 값) */
type BridgeResult<K extends BridgeMethod> = PxeDebugApi[K] extends (...args: never[]) => infer R ? Awaited<R> : never;

interface TabEntry {
  readonly info: LiveTab;
  readonly socket: WebSocket;
  /** 이 탭에 보내고 답을 기다리는 요청 id */
  readonly pending: Set<number>;
}

interface PendingRequest {
  readonly entry: TabEntry;
  readonly method: BridgeMethod;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorCode(err: unknown): string | undefined {
  return isRecord(err) && typeof err.code === 'string' ? err.code : undefined;
}

function rawToText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

/** 탭 메시지를 형식대로 읽는다. 형식이 맞지 않으면 null(무시하거나 hello 전이면 연결을 닫는다) */
function parseClientMessage(text: string): BridgeClientMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  if (value.kind === 'hello') {
    if (typeof value.hookVersion !== 'number' || typeof value.pageUrl !== 'string') return null;
    return { kind: 'hello', hookVersion: value.hookVersion, pageUrl: value.pageUrl };
  }
  if (value.kind === 'response' && typeof value.id === 'number') {
    if (value.ok === true) return { kind: 'response', id: value.id, ok: true, result: value.result };
    if (value.ok === false) {
      const error = typeof value.error === 'string' && value.error !== '' ? value.error : '브라우저 탭이 오류 문구 없이 실패로 답했다';
      return { kind: 'response', id: value.id, ok: false, error };
    }
  }
  return null;
}

/** JSON에서 undefined는 null이 되므로 생략 인자는 보내지 않는다(탭에서 기본값이 적용되게) */
function trimTrailingUndefined(args: readonly unknown[]): unknown[] {
  let end = args.length;
  while (end > 0 && args[end - 1] === undefined) end -= 1;
  return args.slice(0, end);
}

function timeoutMessage(method: BridgeMethod, timeoutMs: number): string {
  return (
    `브라우저 탭이 ${timeoutMs / 1000}초 안에 응답하지 않았다(${method}). ` +
    '탭이 멈췄거나 백그라운드에서 느려졌을 수 있다. 에디터 탭을 새로 고치거나 npm run dev로 연 에디터 탭을 다시 열어라.'
  );
}

function disconnectedMessage(method: BridgeMethod): string {
  return (
    `브라우저 탭 연결이 끊겼다(${method} 요청 중). ` +
    'npm run dev로 연 에디터 탭을 다시 열거나 새로 고치면 몇 초 안에 다시 연결된다.'
  );
}

const CLOSED_MESSAGE =
  '브리지 서버가 닫혀 브라우저 탭 연결이 끊겼다. MCP 서버를 다시 시작한 뒤 npm run dev로 연 에디터 탭을 새로 고쳐라.';

function listenFailureMessage(port: number, err: unknown): string {
  const code = errorCode(err);
  const why =
    code === 'EADDRINUSE'
      ? '이미 다른 프로그램이 이 포트를 쓰고 있다. 다른 Claude Code 세션의 pixel-editor MCP 서버가 쓰고 있을 수 있다.'
      : `${code ?? '오류'}: ${errorMessage(err)}.`;
  return (
    `MCP 브리지 포트 ${port}(${BRIDGE_HOST})를 열지 못했다. ${why} ` +
    '실시간 연결(브라우저 탭)을 끄고 헤드리스 에디터로 계속한다. ' +
    `다른 포트를 쓰려면 환경 변수 ${BRIDGE_PORT_ENV}를 바꾸고, 개발 서버(npm run dev)도 같은 ${BRIDGE_PORT_ENV} 값으로 띄워라.`
  );
}

/** 업그레이드를 받지 않을 때 ws의 abortHandshake와 같은 방식으로 응답을 쓰고 소켓을 닫는다 */
function refuseUpgrade(socket: Duplex, status: 403 | 503): void {
  const text = status === 403 ? 'Forbidden' : 'Service Unavailable';
  socket.on('error', () => socket.destroy());
  socket.once('finish', () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\n` +
      `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
  );
}

function isAllowedOrigin(origin: string | undefined): boolean {
  return origin !== undefined && origin !== '' && ALLOWED_ORIGIN.test(origin);
}

function portFromEnv(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env[BRIDGE_PORT_ENV];
  if (raw === undefined || !/^\d+$/.test(raw)) return BRIDGE_DEFAULT_PORT;
  const port = Number(raw);
  return port >= 1 && port <= 65535 ? port : BRIDGE_DEFAULT_PORT;
}

async function startServer(opts: BridgeServerOptions, helloTimeoutMs: number): Promise<BridgeServer> {
  const log = opts.log ?? ((line: string) => console.error(line));
  const timeoutMs =
    opts.requestTimeoutMs !== undefined && Number.isFinite(opts.requestTimeoutMs) && opts.requestTimeoutMs > 0
      ? opts.requestTimeoutMs
      : BRIDGE_REQUEST_TIMEOUT_MS;
  if (opts.host !== undefined && opts.host !== BRIDGE_HOST) {
    // 다른 주소로 열면 같은 네트워크의 다른 컴퓨터가 에디터를 조작할 수 있다
    log(`MCP 브리지: host '${opts.host}'는 쓰지 않고 ${BRIDGE_HOST}에만 연다.`);
  }

  const tabs: TabEntry[] = [];
  const pending = new Map<number, PendingRequest>();
  const listeners = new Set<() => void>();
  const connections = new Set<Socket>();
  let nextTabId = 1;
  let nextRequestId = 1;
  let listening = false;
  let failure: string | null = null;
  let port = opts.port;
  let closing: Promise<void> | null = null;

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (err) {
        log(`MCP 브리지: 탭 목록 구독자가 오류를 던졌다: ${errorMessage(err)}`);
      }
    }
  };

  const takePending = (id: number): PendingRequest | undefined => {
    const req = pending.get(id);
    if (req === undefined) return undefined;
    pending.delete(id);
    req.entry.pending.delete(id);
    clearTimeout(req.timer);
    return req;
  };

  const failPending = (id: number, error: Error): void => {
    takePending(id)?.reject(error);
  };

  const settleResponse = (entry: TabEntry, msg: BridgeResponse): void => {
    const req = pending.get(msg.id);
    // 다른 탭에 보낸 요청 id로 온 답은 받지 않는다
    if (req === undefined || req.entry !== entry) return;
    takePending(msg.id);
    if (msg.ok) req.resolve(msg.result);
    else req.reject(new Error(msg.error));
  };

  const register = (socket: WebSocket, hookVersion: number, pageUrl: string): TabEntry => {
    const compatible = hookVersion === PXE_HOOK_VERSION;
    const info: LiveTab = { id: nextTabId, pageUrl, connectedAt: new Date().toISOString(), hookVersion, compatible };
    nextTabId += 1;
    const entry: TabEntry = { info, socket, pending: new Set() };
    tabs.push(entry);
    if (compatible) {
      log(`MCP 브리지: 브라우저 탭 #${info.id} 연결됨 (${pageUrl})`);
    } else {
      log(
        `MCP 브리지: 브라우저 탭 #${info.id}(${pageUrl})의 훅 버전 ${hookVersion}이 서버 훅 버전 ${PXE_HOOK_VERSION}과 달라 ` +
          '이 탭은 쓰지 않는다. 에디터 탭을 새로 고쳐라.',
      );
    }
    notify();
    return entry;
  };

  const unregister = (entry: TabEntry): void => {
    const index = tabs.indexOf(entry);
    if (index >= 0) tabs.splice(index, 1);
    for (const id of [...entry.pending]) {
      const req = pending.get(id);
      if (req !== undefined) failPending(id, new Error(disconnectedMessage(req.method)));
    }
    log(`MCP 브리지: 브라우저 탭 #${entry.info.id} 연결 끊김 (${entry.info.pageUrl})`);
    notify();
  };

  const onConnection = (socket: WebSocket): void => {
    let entry: TabEntry | null = null;
    let refused = false;
    const refuse = (reason: string): void => {
      if (refused) return;
      refused = true;
      clearTimeout(helloTimer);
      log(`MCP 브리지: ${reason} 연결을 닫는다.`);
      socket.close(1008, 'hello required');
    };
    const helloTimer = setTimeout(() => {
      if (entry === null) refuse(`${helloTimeoutMs / 1000}초 안에 hello가 오지 않아`);
    }, helloTimeoutMs);

    socket.on('message', (data) => {
      if (refused) return;
      const msg = parseClientMessage(rawToText(data));
      if (entry === null) {
        if (msg === null || msg.kind !== 'hello') {
          refuse('hello보다 다른 메시지가 먼저 와서');
          return;
        }
        clearTimeout(helloTimer);
        entry = register(socket, msg.hookVersion, msg.pageUrl);
        return;
      }
      // 해석할 수 없는 메시지와 두 번째 hello는 무시한다
      if (msg !== null && msg.kind === 'response') settleResponse(entry, msg);
    });
    socket.on('close', () => {
      clearTimeout(helloTimer);
      if (entry !== null) unregister(entry);
    });
    socket.on('error', (err) => {
      log(`MCP 브리지: 탭 연결 오류: ${errorMessage(err)}`);
    });
  };

  const send = (entry: TabEntry, method: BridgeMethod, args: readonly unknown[], label: string | undefined): Promise<unknown> =>
    new Promise<unknown>((resolve, reject) => {
      if (closing !== null) {
        reject(new Error(CLOSED_MESSAGE));
        return;
      }
      if (entry.socket.readyState !== WebSocket.OPEN || !tabs.includes(entry)) {
        reject(new Error(disconnectedMessage(method)));
        return;
      }
      const id = nextRequestId;
      nextRequestId += 1;
      const params = trimTrailingUndefined(args);
      const request: BridgeRequest =
        label === undefined ? { kind: 'request', id, method, params } : { kind: 'request', id, method, params, label };
      let text: string;
      try {
        text = JSON.stringify(request);
      } catch (err) {
        reject(new Error(`${method} 요청 인자를 JSON으로 바꾸지 못했다: ${errorMessage(err)}`));
        return;
      }
      const timer = setTimeout(() => failPending(id, new Error(timeoutMessage(method, timeoutMs))), timeoutMs);
      pending.set(id, { entry, method, resolve, reject, timer });
      entry.pending.add(id);
      entry.socket.send(text, (err) => {
        if (err) failPending(id, new Error(disconnectedMessage(method)));
      });
    });

  const makeTarget = (entry: TabEntry, label: string | undefined): EditorTarget => {
    // 탭의 결과는 JSON이라 형식을 실행 중에 검사하지 않는다. 계약(B40)상 탭은 같은 이름의 훅 함수 결과를 그대로 보내므로
    // 메서드마다 그 훅 함수의 반환 타입으로 넘긴다
    function call<K extends BridgeMethod>(method: K, args: readonly unknown[]): Promise<BridgeResult<K>>;
    function call(method: BridgeMethod, args: readonly unknown[]): Promise<unknown> {
      return send(entry, method, args, label);
    }
    // BRIDGE_METHODS의 키마다 함수 하나. 훅 함수가 늘면 EditorTarget 타입 검사가 여기를 채우라고 알린다
    return {
      kind: 'live',
      label: entry.info.pageUrl,
      summary: (...args) => call('summary', args),
      getPixel: (...args) => call('getPixel', args),
      getCompositePixel: (...args) => call('getCompositePixel', args),
      celHash: (...args) => call('celHash', args),
      celCopy: (...args) => call('celCopy', args),
      alphaStats: (...args) => call('alphaStats', args),
      colorCounts: (...args) => call('colorCounts', args),
      run: (...args) => call('run', args),
      stroke: (...args) => call('stroke', args),
      exportPng: (...args) => call('exportPng', args),
      exportSheet: (...args) => call('exportSheet', args),
      savePalette: (...args) => call('savePalette', args),
      loadPalette: (...args) => call('loadPalette', args),
      saveProject: (...args) => call('saveProject', args),
      loadProject: (...args) => call('loadProject', args),
      drawPixelMap: (...args) => call('drawPixelMap', args),
      readPixelMap: (...args) => call('readPixelMap', args),
      previewImage: (...args) => call('previewImage', args),
    };
  };

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  wss.on('error', (err) => log(`MCP 브리지: WebSocket 서버 오류: ${errorMessage(err)}`));

  const http = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', `http://${BRIDGE_HOST}`).pathname;
    if (req.method === 'GET' && path === BRIDGE_HEALTH_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(HEALTH));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  });
  http.on('connection', (socket) => {
    // close()가 남은 연결(상태 경로 keep-alive, 업그레이드 중인 소켓)을 끊어 포트를 바로 놓게 한다
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
  });
  http.on('upgrade', (req, socket, head) => {
    if (closing !== null) {
      refuseUpgrade(socket, 503);
      return;
    }
    const origin = req.headers.origin;
    if (!isAllowedOrigin(origin)) {
      // 다른 웹 페이지가 접속해 에디터를 조작하지 못하게 한다
      log(`MCP 브리지: Origin '${origin ?? '(없음)'}'의 WebSocket 접속을 거절했다(http://localhost·http://127.0.0.1만 받는다).`);
      refuseUpgrade(socket, 403);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  });

  const listenError = await new Promise<unknown>((resolve) => {
    const onError = (err: Error): void => {
      http.off('listening', onListening);
      resolve(err);
    };
    const onListening = (): void => {
      http.off('error', onError);
      resolve(null);
    };
    http.once('error', onError);
    http.once('listening', onListening);
    try {
      http.listen(opts.port, BRIDGE_HOST);
    } catch (err) {
      // 범위 밖 포트 번호는 listen이 바로 던진다
      http.off('error', onError);
      http.off('listening', onListening);
      resolve(err);
    }
  });
  http.on('error', (err) => log(`MCP 브리지: HTTP 서버 오류: ${errorMessage(err)}`));

  if (listenError === null) {
    listening = true;
    const address = http.address();
    if (address !== null && typeof address === 'object') port = address.port;
    log(`MCP 브리지: ws://${BRIDGE_HOST}:${port}/ 에서 브라우저 탭 연결을 기다린다.`);
  } else {
    failure = listenFailureMessage(opts.port, listenError);
    log(failure);
  }

  const doClose = async (): Promise<void> => {
    listening = false;
    for (const id of [...pending.keys()]) failPending(id, new Error(CLOSED_MESSAGE));
    for (const client of wss.clients) client.terminate();
    const wssClosed = new Promise<void>((resolve) => wss.close(() => resolve()));
    const httpClosed = new Promise<void>((resolve) => {
      if (!http.listening) {
        resolve();
        return;
      }
      http.close(() => resolve());
    });
    for (const socket of connections) socket.destroy();
    await Promise.all([wssClosed, httpClosed]);
  };

  return {
    port: () => port,
    listening: () => listening,
    error: () => failure,
    tabs: () => tabs.map((entry) => entry.info),
    target: (label?: string) => {
      if (closing !== null) return null;
      for (let i = tabs.length - 1; i >= 0; i -= 1) {
        const entry = tabs[i];
        if (entry !== undefined && entry.info.compatible && entry.socket.readyState === WebSocket.OPEN) {
          return makeTarget(entry, label);
        }
      }
      return null;
    },
    onTabsChanged: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      if (closing === null) closing = doClose();
      return closing;
    },
  };
}

/** 테스트에서 hello 대기 시간을 줄여 시험할 수 있게 만든다. 실제 서버는 bridgeServerApi를 쓴다 */
export function createBridgeServerApi(helloTimeoutMs: number = BRIDGE_HELLO_TIMEOUT_MS): BridgeServerApi {
  return {
    start: (opts) => startServer(opts, helloTimeoutMs),
    portFromEnv,
    isAllowedOrigin,
  };
}

export const bridgeServerApi: BridgeServerApi = createBridgeServerApi();
