// 브라우저 브리지 클라이언트(개정 5). 개발 모드에서 main.ts가 동적 import로 불러와 window.__pxe를 MCP 서버에 잇는다.
// Node 테스트가 이 파일을 가져다 쓰므로 모듈 최상위에서 window·document·WebSocket·fetch에 접근하지 않는다.
// MCP 서버 코드는 Node 전용이라 가져오지 않는다. 브리지 상수·메시지 형식은 src/debug/types.ts에 있다.
// (개정 6) 사람이 캔버스를 누르고 있는 동안(deps.isBusy) 쓰기 요청은 줄에서 기다린다. 훅 함수가 새 트랜잭션을 열면
// 사람의 활성 트랜잭션이 알림 없이 취소되어 사람의 획이 사라지기 때문이다(N7).
import type { UiThemeVar } from '../ui/types';
import {
  BRIDGE_BUSY_MESSAGE,
  BRIDGE_BUSY_POLL_MS,
  BRIDGE_BUSY_WAIT_MS,
  BRIDGE_HOST,
  BRIDGE_METHODS,
  BRIDGE_NOTICES,
  BRIDGE_RETRY_MAX_MS,
  BRIDGE_RETRY_MIN_MS,
  BRIDGE_STATUS_PATH,
  BRIDGE_UI,
  BRIDGE_WAIT_WHILE_BUSY,
} from './types';
import type {
  BridgeClientApi,
  BridgeClientDeps,
  BridgeClientHandle,
  BridgeClientState,
  BridgeClientStatus,
  BridgeDevStatus,
  BridgeHello,
  BridgeMethod,
  BridgeResponse,
  BridgeSocket,
  BridgeSocketFactory,
  BridgeTimers,
  PxeDebugApi,
} from './types';

/** 연결 표시 글자 색. 이름을 계약 UI_THEME_VARS에서 타입으로 확인한다 */
const ACCENT_VAR: UiThemeVar = '--pxe-accent';

const IDLE_STATUS: BridgeClientStatus = { state: 'idle', port: null, lastLabel: null, connectedAt: null };

export interface BridgeIndicatorView {
  readonly hidden: boolean;
  readonly state: BridgeClientState;
  readonly text: string;
  readonly title: string;
}

/** 연결 표시 요소에 적을 값. connected일 때만 보인다 */
export function indicatorView(status: BridgeClientStatus): BridgeIndicatorView {
  return {
    hidden: status.state !== 'connected',
    state: status.state,
    text: BRIDGE_UI.label,
    title: `MCP 브리지 ${BRIDGE_HOST}:${status.port ?? '?'} · 최근 작업: ${status.lastLabel ?? '없음'}`,
  };
}

// ── 요청 해석·실행 ──

interface IncomingRequest {
  readonly id: number;
  readonly method: unknown;
  readonly params: unknown;
  readonly label: string | null;
}

/** 서버 메시지를 해석한다. JSON이 아니거나 request가 아니거나 id가 숫자가 아니면 null(답하지 않는다) */
function parseRequest(data: string): IncomingRequest | null {
  let msg: unknown;
  try {
    msg = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof msg !== 'object' || msg === null) return null;
  if (!('kind' in msg) || msg.kind !== 'request') return null;
  if (!('id' in msg) || typeof msg.id !== 'number' || !Number.isFinite(msg.id)) return null;
  return {
    id: msg.id,
    method: 'method' in msg ? msg.method : undefined,
    params: 'params' in msg ? msg.params : undefined,
    label: 'label' in msg && typeof msg.label === 'string' ? msg.label : null,
  };
}

/** 자기 속성만 본다. 'constructor'·'__proto__'·'toString' 같은 상속 이름과 표에서 뺀 'pixelToClient'·'version'이 통과하지 않는다 */
function isBridgeMethod(name: string): name is BridgeMethod {
  return Object.hasOwn(BRIDGE_METHODS, name);
}

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  try {
    return String(e);
  } catch {
    return '알 수 없는 오류';
  }
}

function failure(id: number, error: string): BridgeResponse {
  return { kind: 'response', id, ok: false, error };
}

/** 사람 획이 끝나기를 줄에서 기다리는 요청(개정 6) */
interface PendingRequest {
  readonly req: IncomingRequest;
  readonly method: BridgeMethod;
  /** 요청을 받은 소켓의 번호. 응답은 이 소켓이 아직 열려 있을 때만 보낸다 */
  readonly socketToken: number;
  /** 받은 시각(deps.now) */
  readonly receivedAt: number;
}

/** 허용된 훅 함수만 부르고 결과를 BridgeResponse로 만든다. 예외·거부는 ok false로 바꾼다 */
async function execute(api: PxeDebugApi, req: IncomingRequest): Promise<BridgeResponse> {
  const { id, method } = req;
  if (typeof method !== 'string' || !isBridgeMethod(method)) {
    return failure(id, '허용되지 않은 함수: ' + String(method));
  }
  if (req.params !== undefined && !Array.isArray(req.params)) {
    return failure(id, `params가 배열이 아니다: ${method}`);
  }
  const raw: readonly unknown[] = req.params ?? [];
  // 서버는 뒤쪽 undefined 인자를 잘라 보내고 JSON은 undefined를 나타내지 못해 null로 온다. 최상위만 되돌린다
  const args = raw.map((v) => (v === null ? undefined : v));
  const fn: unknown = api[method];
  if (typeof fn !== 'function') return failure(id, `훅에 ${method} 함수가 없다`);
  try {
    const value: unknown = await Reflect.apply(fn, api, args);
    return { kind: 'response', id, ok: true, result: value === undefined ? null : value };
  } catch (e) {
    return failure(id, errorText(e));
  }
}

function serialize(res: BridgeResponse): string {
  try {
    return JSON.stringify(res);
  } catch (e) {
    return JSON.stringify(failure(res.id, '결과를 JSON으로 바꾸지 못했다: ' + errorText(e)));
  }
}

function sendQuietly(socket: BridgeSocket, data: string): void {
  try {
    socket.send(data);
  } catch {
    // 이미 닫힌 소켓이면 보낼 곳이 없다. 닫힘 사건이 따로 와서 재접속한다
  }
}

function closeQuietly(socket: BridgeSocket): void {
  try {
    socket.close();
  } catch {
    // 닫기 실패는 상태에 영향이 없다
  }
}

function isPort(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/** 전역 setTimeout·clearTimeout. 핸들 타입이 환경(DOM·Node)마다 달라 번호로 감싼다 */
function createDefaultTimers(): BridgeTimers {
  const handles = new Map<number, ReturnType<typeof setTimeout>>();
  let next = 0;
  return {
    set(fn, ms) {
      const key = ++next;
      handles.set(
        key,
        setTimeout(() => {
          handles.delete(key);
          fn();
        }, ms),
      );
      return key;
    },
    clear(handle) {
      if (typeof handle !== 'number') return;
      const h = handles.get(handle);
      if (h === undefined) return;
      clearTimeout(h);
      handles.delete(handle);
    },
  };
}

// ── 연결 상태 기계 ──

function start(deps: BridgeClientDeps): BridgeClientHandle {
  const timers = deps.timers ?? createDefaultTimers();
  const clock = (): number => (deps.now === undefined ? Date.now() : deps.now());
  let state: BridgeClientState = 'idle';
  let port: number | null = null;
  let lastLabel: string | null = null;
  let connectedAt: string | null = null;
  let delay = BRIDGE_RETRY_MIN_MS;
  let stopped = false;

  let retryHandle: unknown = null;
  let hasRetry = false;
  // 번호가 바뀌면 그 전에 잡아 둔 타이머 함수·상태 조회 결과·소켓 사건은 아무 일도 하지 않는다
  let retryToken = 0;
  let attemptToken = 0;
  let socketToken = 0;
  let socket: BridgeSocket | null = null;

  // (개정 6) 사람 획 동안 미룬 요청 줄(FIFO)과 확인 타이머. 재접속 타이머와 따로 둔다
  const queue: PendingRequest[] = [];
  let pollHandle: unknown = null;
  let hasPoll = false;
  let pollToken = 0;

  const status = (): BridgeClientStatus => ({ state, port, lastLabel, connectedAt });

  /** 사람이 캔버스를 누르고 있는지. 없거나 던지면 false(기다리지 않는다) */
  function busy(): boolean {
    if (deps.isBusy === undefined) return false;
    try {
      return deps.isBusy() === true;
    } catch {
      return false;
    }
  }

  function emit(): void {
    try {
      deps.onStatus(status());
    } catch (e) {
      console.error('[pxe-mcp] 연결 상태 표시 갱신 실패', e);
    }
  }

  /** 상태 표시줄 알림. 거부·예외는 무시한다(알림 실패가 연결을 끊지 않게) */
  function notify(text: string): void {
    try {
      Promise.resolve(deps.api.run({ type: 'notice.show', level: 'info', text })).catch(() => undefined);
    } catch {
      // 무시
    }
  }

  function clearRetry(): void {
    retryToken++;
    if (!hasRetry) return;
    const h = retryHandle;
    hasRetry = false;
    retryHandle = null;
    try {
      timers.clear(h);
    } catch {
      // 무시
    }
  }

  function scheduleRetry(ms: number): void {
    clearRetry();
    const token = ++retryToken;
    hasRetry = true;
    retryHandle = timers.set(() => {
      if (stopped || token !== retryToken) return;
      hasRetry = false;
      retryHandle = null;
      attempt();
    }, ms);
  }

  /** 지금 간격으로 재시도를 예약하고, 다음 간격은 두 배(최대값에서 멈춤)로 늘린다 */
  function retryLater(): void {
    const ms = delay;
    delay = Math.min(delay * 2, BRIDGE_RETRY_MAX_MS);
    scheduleRetry(ms);
  }

  function attempt(): void {
    if (stopped) return;
    const token = ++attemptToken;
    let pending: Promise<BridgeDevStatus>;
    try {
      pending = Promise.resolve(deps.fetchStatus());
    } catch (e) {
      pending = Promise.reject(e);
    }
    pending.then(
      (s) => {
        if (stopped || token !== attemptToken) return;
        onDevStatus(s);
      },
      () => {
        if (stopped || token !== attemptToken) return;
        retryLater();
      },
    );
  }

  function onDevStatus(s: BridgeDevStatus): void {
    const validPort = isPort(s.port);
    if (!s.available || !validPort) {
      if (validPort && port !== s.port) {
        port = s.port;
        emit();
      }
      retryLater();
      return;
    }
    port = s.port;
    state = 'connecting';
    emit();
    openSocket(s.port);
  }

  function openSocket(p: number): void {
    const token = ++socketToken;
    const current = (): boolean => !stopped && token === socketToken;
    let mine: BridgeSocket | null = null;
    // 팩토리가 돌려주기 전에 open이 오면 소켓을 받은 뒤 처리한다
    let openPending = false;
    let created: BridgeSocket;
    try {
      created = deps.createSocket(`ws://${BRIDGE_HOST}:${p}/`, {
        onOpen: () => {
          if (!current()) return;
          if (mine === null) {
            openPending = true;
            return;
          }
          handleOpen(mine);
        },
        onMessage: (data) => {
          if (!current()) return;
          handleMessage(token, data);
        },
        onClose: () => {
          if (!current()) return;
          handleClose();
        },
      });
    } catch {
      // 주소가 잘못됐거나 소켓을 만들 수 없음: 연결 실패와 같게 다룬다
      if (!current()) return;
      handleClose();
      return;
    }
    if (!current()) {
      // 만드는 동안 닫혔거나 멈췄다
      closeQuietly(created);
      return;
    }
    mine = created;
    socket = created;
    if (openPending) handleOpen(created);
  }

  function handleOpen(sock: BridgeSocket): void {
    const hello: BridgeHello = { kind: 'hello', hookVersion: deps.api.version, pageUrl: deps.pageUrl };
    sendQuietly(sock, JSON.stringify(hello));
    state = 'connected';
    connectedAt = new Date().toISOString();
    delay = BRIDGE_RETRY_MIN_MS;
    emit();
    notify(BRIDGE_NOTICES.connected);
  }

  function handleClose(): void {
    const wasConnected = state === 'connected';
    socketToken++;
    // 끊긴 소켓의 요청은 답할 곳이 없다. 서버가 끊김 오류로 답하므로 버린다(새 소켓에 옛 요청을 실행·응답하지 않는다)
    dropQueue();
    const old = socket;
    socket = null;
    if (old !== null) closeQuietly(old);
    if (wasConnected) notify(BRIDGE_NOTICES.disconnected);
    state = 'waiting';
    connectedAt = null;
    emit();
    // 연결돼 있다가 끊겼으면 서버가 곧 다시 뜰 수 있으므로 최소 간격부터 다시 센다
    if (wasConnected) delay = BRIDGE_RETRY_MIN_MS;
    retryLater();
  }

  /** 요청을 받은 소켓이 아직 지금 소켓일 때만 보낸다 */
  function reply(token: number, response: BridgeResponse): void {
    if (stopped || token !== socketToken || socket === null) return;
    sendQuietly(socket, serialize(response));
  }

  /** 훅 함수를 실제로 부른다. 최근 작업 표시는 실행할 때 바꾼다(줄에서 기다리는 동안은 바꾸지 않는다) */
  async function runRequest(token: number, req: IncomingRequest): Promise<void> {
    try {
      lastLabel = req.label ?? String(req.method);
      emit();
      const response = await execute(deps.api, req);
      reply(token, response);
    } catch (e) {
      console.error('[pxe-mcp] 요청 처리 실패', e);
    }
  }

  // ── (개정 6) 사람 획 대기 줄. 실행 순서 규칙은 계약 BridgeClientApi.start 주석 1)~5) ──

  function clearPoll(): void {
    pollToken++;
    if (!hasPoll) return;
    const h = pollHandle;
    hasPoll = false;
    pollHandle = null;
    try {
      timers.clear(h);
    } catch {
      // 무시
    }
  }

  /** 확인 타이머는 하나만 둔다. 이미 걸려 있으면 그대로 둔다 */
  function ensurePoll(): void {
    if (hasPoll || stopped) return;
    const token = ++pollToken;
    hasPoll = true;
    pollHandle = timers.set(() => {
      if (stopped || token !== pollToken) return;
      hasPoll = false;
      pollHandle = null;
      drainQueue();
    }, BRIDGE_BUSY_POLL_MS);
  }

  /** 줄을 답 없이 비우고 확인 타이머를 지운다(끊김·stop) */
  function dropQueue(): void {
    queue.length = 0;
    clearPoll();
  }

  /**
   * 줄 앞에서부터 처리한다. 손을 뗐으면 실행, 누르는 중이면 읽기는 실행·오래 기다린 쓰기는 대기 초과로 답하고,
   * 그 밖이면 멈추고 다음 확인을 건다. 앞 요청의 응답을 기다리지 않고 받은 순서대로 부른다(훅 함수의 적용 순서가 받은 순서다)
   */
  function drainQueue(): void {
    while (queue.length > 0 && !stopped) {
      const head = queue[0];
      if (head === undefined) break;
      if (!busy() || !BRIDGE_WAIT_WHILE_BUSY[head.method]) {
        queue.shift();
        void runRequest(head.socketToken, head.req);
        continue;
      }
      if (clock() - head.receivedAt >= BRIDGE_BUSY_WAIT_MS) {
        queue.shift();
        reply(head.socketToken, failure(head.req.id, BRIDGE_BUSY_MESSAGE));
        continue;
      }
      ensurePoll();
      return;
    }
  }

  function handleMessage(token: number, data: string): void {
    const req = parseRequest(data);
    if (req === null) return;
    const method = req.method;
    // 1) 허락되지 않은 함수는 줄과 상관없이 바로 오류로 답한다(execute가 허용 검사를 한다)
    if (typeof method !== 'string' || !isBridgeMethod(method)) {
      void runRequest(token, req);
      return;
    }
    // 2) 줄이 비어 있고 읽기거나 사람이 누르고 있지 않으면 바로 실행한다
    if (queue.length === 0 && (!BRIDGE_WAIT_WHILE_BUSY[method] || !busy())) {
      void runRequest(token, req);
      return;
    }
    // 3) 그 밖에는 받은 순서를 지키려고 줄 끝에 선다
    queue.push({ req, method, socketToken: token, receivedAt: clock() });
    ensurePoll();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    clearRetry();
    dropQueue();
    attemptToken++;
    socketToken++;
    const old = socket;
    socket = null;
    if (old !== null) closeQuietly(old);
    state = 'idle';
    connectedAt = null;
    emit();
  }

  state = 'waiting';
  emit();
  attempt();

  return { status, stop };
}

// ── 연결 표시 ──

function mountIndicator(host: HTMLElement): (status: BridgeClientStatus) => void {
  const doc = host.ownerDocument;
  // 모듈을 다시 불러도 같은 id 요소가 두 개 생기지 않게 앞의 것을 지운다
  doc.getElementById(BRIDGE_UI.indicatorId)?.remove();
  const el = doc.createElement('span');
  el.id = BRIDGE_UI.indicatorId;
  el.style.marginLeft = 'auto';
  el.style.color = `var(${ACCENT_VAR})`;
  el.style.fontWeight = 'bold';
  const apply = (status: BridgeClientStatus): void => {
    const view = indicatorView(status);
    el.hidden = view.hidden;
    el.textContent = view.text;
    el.title = view.title;
    el.setAttribute(BRIDGE_UI.stateAttr, view.state);
  };
  apply(IDLE_STATUS);
  host.append(el);
  return apply;
}

// ── 브라우저용 소켓·상태 조회 ──

type WindowWithWebSocket = Window & { readonly WebSocket: typeof WebSocket };

/** 계약의 Window 타입에는 WebSocket 생성자가 없어 실제 값으로 확인한다 */
function hasWebSocket(win: Window): win is WindowWithWebSocket {
  return typeof Reflect.get(win, 'WebSocket') === 'function';
}

function domSocketFactory(win: Window): BridgeSocketFactory {
  return (url, handlers) => {
    if (!hasWebSocket(win)) throw new Error('이 창에서 WebSocket을 쓸 수 없다');
    const ws = new win.WebSocket(url);
    let closed = false;
    // 오류 뒤에는 닫힘이 따라온다. 둘 중 먼저 온 것에서 한 번만 알린다
    const closeOnce = (): void => {
      if (closed) return;
      closed = true;
      handlers.onClose();
    };
    ws.addEventListener('open', () => {
      if (!closed) handlers.onOpen();
    });
    ws.addEventListener('message', (event: MessageEvent) => {
      if (!closed && typeof event.data === 'string') handlers.onMessage(event.data);
    });
    ws.addEventListener('close', closeOnce);
    ws.addEventListener('error', closeOnce);
    return {
      send: (data) => ws.send(data),
      close: () => ws.close(),
    };
  };
}

function readDevStatus(v: unknown): BridgeDevStatus | null {
  if (typeof v !== 'object' || v === null) return null;
  if (!('available' in v) || !('port' in v)) return null;
  const available = v.available;
  const port = v.port;
  if (typeof available !== 'boolean' || typeof port !== 'number' || !isPort(port)) return null;
  return { available, port };
}

function domStatusFetcher(win: Window): () => Promise<BridgeDevStatus> {
  return async () => {
    const res = await win.fetch(BRIDGE_STATUS_PATH, { cache: 'no-store' });
    if (res.status !== 200) throw new Error(`브리지 상태 경로가 ${res.status}로 답했다`);
    const body: unknown = await res.json();
    const s = readDevStatus(body);
    if (s === null) throw new Error('브리지 상태 본문이 {available: boolean, port: number} 형식이 아니다');
    return s;
  };
}

export const bridgeClientApi: BridgeClientApi = {
  start,
  mountIndicator,
  domSocketFactory,
  domStatusFetcher,
};
