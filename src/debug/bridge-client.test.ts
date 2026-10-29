import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { bridgeClientApi, indicatorView } from './bridge-client';
import { BRIDGE_NOTICES } from './types';
import type {
  BridgeClientHandle,
  BridgeClientStatus,
  BridgeDevStatus,
  BridgeSocket,
  BridgeSocketFactory,
  BridgeSocketHandlers,
  BridgeTimers,
  PxeDebugApi,
} from './types';

// 가짜 의존성. 기대값은 결과를 직접 적고, 구현과 같은 계산으로 만들지 않는다.

const PAGE_URL = 'http://localhost:5173/';

interface FakeTimer {
  readonly fn: () => void;
  readonly ms: number;
  cleared: boolean;
  /** 테스트가 fire()로 실행했으면 true(개정 6 테스트만 쓴다) */
  fired: boolean;
}

function fakeTimers(): { timers: BridgeTimers; list: FakeTimer[] } {
  const list: FakeTimer[] = [];
  const timers: BridgeTimers = {
    set(fn, ms) {
      const t: FakeTimer = { fn, ms, cleared: false, fired: false };
      list.push(t);
      return t;
    },
    clear(handle) {
      for (const t of list) if (t === handle) t.cleared = true;
    },
  };
  return { timers, list };
}

interface FakeSocket {
  readonly url: string;
  readonly handlers: BridgeSocketHandlers;
  readonly sent: string[];
  closed: number;
}

interface ApiCall {
  readonly name: string;
  readonly args: readonly unknown[];
}

type Impl = Record<string, (...args: unknown[]) => unknown>;

/** version 2와 필요한 함수만 가진 객체. 부른 함수와 인자를 기록한다 */
function fakeApi(impl: Impl): { api: PxeDebugApi; calls: ApiCall[] } {
  const calls: ApiCall[] = [];
  const obj: Record<string, unknown> = {};
  Object.defineProperty(obj, 'version', { value: 2, enumerable: true });
  for (const [name, f] of Object.entries(impl)) {
    // '__proto__'도 자기 속성으로 만들려고 defineProperty를 쓴다
    Object.defineProperty(obj, name, {
      enumerable: true,
      value: (...args: unknown[]) => {
        calls.push({ name, args });
        return f(...args);
      },
    });
  }
  return { api: obj as unknown as PxeDebugApi, calls };
}

function isNotice(a: unknown): boolean {
  return typeof a === 'object' && a !== null && 'type' in a && a.type === 'notice.show';
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(v: T): void;
  reject(e: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (v: T) => void = () => undefined;
  let reject: (e: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

interface Harness {
  readonly handle: BridgeClientHandle;
  readonly calls: ApiCall[];
  readonly timers: FakeTimer[];
  readonly sockets: FakeSocket[];
  readonly fetchStatus: Mock<() => Promise<BridgeDevStatus>>;
  readonly createSocket: Mock<BridgeSocketFactory>;
  readonly statuses: BridgeClientStatus[];
  /** next: 다음 fetchStatus가 돌려줄 값. Error면 거부, Deferred면 그 약속 */
  readonly ctl: { next: BridgeDevStatus | Error | Deferred<BridgeDevStatus> };
}

const DEFAULT_IMPL: Impl = {
  run: () => Promise.resolve({ ok: true }),
};

/** (개정 6) 사람 획 대기 검사용 선택 의존성. 생략하면 기존 테스트와 같이 isBusy·now 없이 시작한다 */
interface ExtraDeps {
  readonly isBusy?: () => boolean;
  readonly now?: () => number;
}

function setup(first: Harness['ctl']['next'], impl: Impl = {}, extra: ExtraDeps = {}): Harness {
  const t = fakeTimers();
  const sockets: FakeSocket[] = [];
  const { api, calls } = fakeApi({ ...DEFAULT_IMPL, ...impl });
  const statuses: BridgeClientStatus[] = [];
  const ctl: Harness['ctl'] = { next: first };
  const fetchStatus = vi.fn((): Promise<BridgeDevStatus> => {
    const n = ctl.next;
    if (n instanceof Error) return Promise.reject(n);
    if ('promise' in n) return n.promise;
    return Promise.resolve(n);
  });
  const createSocket = vi.fn((url: string, handlers: BridgeSocketHandlers): BridgeSocket => {
    const s: FakeSocket = { url, handlers, sent: [], closed: 0 };
    sockets.push(s);
    return {
      send: (d) => {
        s.sent.push(d);
      },
      close: () => {
        s.closed++;
      },
    };
  });
  const handle = bridgeClientApi.start({
    api,
    pageUrl: PAGE_URL,
    fetchStatus,
    createSocket,
    onStatus: (st) => statuses.push(st),
    timers: t.timers,
    ...extra,
  });
  return { handle, calls, timers: t.list, sockets, fetchStatus, createSocket, statuses, ctl };
}

/** 6123 포트로 접속해 open까지 마친 상태 */
async function connected(impl: Impl = {}, extra: ExtraDeps = {}): Promise<{ h: Harness; sock: FakeSocket }> {
  const h = setup({ available: true, port: 6123 }, impl, extra);
  await flush();
  const sock = h.sockets[0];
  if (sock === undefined) throw new Error('소켓이 열리지 않았다');
  sock.handlers.onOpen();
  return { h, sock };
}

/** 요청을 보내고 처리가 끝나기를 기다린 뒤, 그 사이 새로 보낸 메시지를 해석해 돌려준다 */
async function request(sock: FakeSocket, msg: unknown): Promise<unknown[]> {
  const before = sock.sent.length;
  sock.handlers.onMessage(typeof msg === 'string' ? msg : JSON.stringify(msg));
  await flush();
  return sock.sent.slice(before).map((s) => JSON.parse(s));
}

const noticeTexts = (calls: readonly ApiCall[]): unknown[] =>
  calls.filter((c) => c.name === 'run' && isNotice(c.args[0])).map((c) => {
    const a = c.args[0];
    return typeof a === 'object' && a !== null && 'text' in a ? a.text : undefined;
  });

describe('bridge-client start: 상태 조회와 재시도', () => {
  it("start 직후 status().state가 'waiting'이고 fetchStatus가 한 번 불렸다. fetchStatus가 {available: false, port: 5199}를 다섯 번 돌려주는 동안 timers.set이 받은 지연이 차례로 1000, 2000, 4000, 5000, 5000이고 createSocket은 불리지 않는다", async () => {
    const h = setup({ available: false, port: 5199 });
    expect(h.handle.status().state).toBe('waiting');
    expect(h.fetchStatus).toHaveBeenCalledTimes(1);
    expect(h.statuses.map((s) => s.state)).toEqual(['waiting']);
    for (let i = 0; i < 5; i++) {
      await flush();
      expect(h.fetchStatus).toHaveBeenCalledTimes(i + 1);
      expect(h.timers).toHaveLength(i + 1);
      if (i < 4) h.timers[i]?.fn();
    }
    expect(h.timers.map((t) => t.ms)).toEqual([1000, 2000, 4000, 5000, 5000]);
    expect(h.createSocket).not.toHaveBeenCalled();
    expect(h.handle.status()).toStrictEqual({ state: 'waiting', port: 5199, lastLabel: null, connectedAt: null });
  });

  it('fetchStatus가 거부해도 같은 간격(1000, 2000, 4000)으로 다시 조회하고 소켓을 열지 않는다', async () => {
    const h = setup(new Error('연결 거부'));
    for (let i = 0; i < 3; i++) {
      await flush();
      h.timers[i]?.fn();
    }
    await flush();
    expect(h.fetchStatus).toHaveBeenCalledTimes(4);
    expect(h.timers.map((t) => t.ms)).toEqual([1000, 2000, 4000, 5000]);
    expect(h.createSocket).not.toHaveBeenCalled();
    expect(h.handle.status().state).toBe('waiting');
    expect(h.handle.status().port).toBeNull();
  });

  it('fetchStatus가 동기로 던져도 재시도 타이머를 건다', async () => {
    const h = setup({ available: false, port: 5199 });
    h.fetchStatus.mockImplementationOnce(() => {
      throw new Error('동기 오류');
    });
    await flush();
    h.timers[0]?.fn();
    await flush();
    expect(h.fetchStatus).toHaveBeenCalledTimes(2);
    expect(h.timers.map((t) => t.ms)).toEqual([1000, 2000]);
  });
});

describe('bridge-client start: 접속과 hello', () => {
  it("fetchStatus가 {available: true, port: 6123}이면 createSocket이 'ws://127.0.0.1:6123/'으로 불린다. onOpen 뒤 처음 보낸 메시지가 {kind: 'hello', hookVersion: 2, pageUrl}이고, state가 'connected'이며 onStatus가 connected 상태로 불렸고, api.run이 {type: 'notice.show', level: 'info', text: BRIDGE_NOTICES.connected}로 불렸다", async () => {
    const h = setup({ available: true, port: 6123 });
    await flush();
    expect(h.createSocket).toHaveBeenCalledTimes(1);
    expect(h.createSocket.mock.calls[0]?.[0]).toBe('ws://127.0.0.1:6123/');
    expect(h.handle.status().state).toBe('connecting');
    expect(h.timers).toHaveLength(0);

    const sock = h.sockets[0];
    if (sock === undefined) throw new Error('소켓 없음');
    expect(sock.sent).toEqual([]);
    sock.handlers.onOpen();

    expect(sock.sent).toHaveLength(1);
    expect(JSON.parse(sock.sent[0] ?? '')).toStrictEqual({ kind: 'hello', hookVersion: 2, pageUrl: 'http://localhost:5173/' });
    const st = h.handle.status();
    expect(st.state).toBe('connected');
    expect(st.port).toBe(6123);
    expect(st.connectedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(h.statuses.map((s) => s.state)).toEqual(['waiting', 'connecting', 'connected']);
    expect(h.statuses.at(-1)).toStrictEqual(st);
    expect(h.calls).toStrictEqual([
      {
        name: 'run',
        args: [
          {
            type: 'notice.show',
            level: 'info',
            text: 'Claude Code(MCP)가 이 탭에 연결되었습니다. Claude가 고친 내용이 바로 보입니다.',
          },
        ],
      },
    ]);
    expect(noticeTexts(h.calls)).toEqual([BRIDGE_NOTICES.connected]);
  });

  it('연결 알림의 api.run이 거부하거나 던져도 connected를 유지한다', async () => {
    const a = await connected({ run: () => Promise.reject(new Error('알림 실패')) });
    await flush();
    expect(a.h.handle.status().state).toBe('connected');
    const b = await connected({
      run: () => {
        throw new Error('알림 예외');
      },
    });
    expect(b.h.handle.status().state).toBe('connected');
  });
});

describe('bridge-client 요청 처리', () => {
  it("요청 {kind: 'request', id: 7, method: 'summary', params: []}에 {kind: 'response', id: 7, ok: true, result: (가짜 summary 결과)}로 답한다. params [1, 2, null]인 getPixel 요청은 api.getPixel을 (1, 2, undefined)로 부른다. Promise를 돌려주는 run의 결과도 기다려 보낸다. 결과가 undefined면 result가 null이다", async () => {
    const gate = deferred<{ ok: boolean; message: string }>();
    const { h, sock } = await connected({
      summary: () => ({ width: 16, height: 24, layers: [{ id: 'L1', name: '몸' }] }),
      getPixel: () => '#08f8f8ff',
      run: (a) => (isNotice(a) ? Promise.resolve({ ok: true }) : gate.promise),
      loadPalette: () => undefined,
    });

    expect(await request(sock, { kind: 'request', id: 7, method: 'summary', params: [] })).toStrictEqual([
      { kind: 'response', id: 7, ok: true, result: { width: 16, height: 24, layers: [{ id: 'L1', name: '몸' }] } },
    ]);

    expect(await request(sock, { kind: 'request', id: 8, method: 'getPixel', params: [1, 2, null] })).toStrictEqual([
      { kind: 'response', id: 8, ok: true, result: '#08f8f8ff' },
    ]);
    const gp = h.calls.filter((c) => c.name === 'getPixel');
    expect(gp).toHaveLength(1);
    expect(gp[0]?.args).toHaveLength(3);
    expect(gp[0]?.args).toStrictEqual([1, 2, undefined]);

    // run은 약속이 풀릴 때까지 답하지 않는다
    const before = sock.sent.length;
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 9, method: 'run', params: [{ type: 'edit.undo' }] }));
    await flush();
    expect(sock.sent).toHaveLength(before);
    expect(h.calls.at(-1)).toStrictEqual({ name: 'run', args: [{ type: 'edit.undo' }] });
    gate.resolve({ ok: true, message: '되돌렸다' });
    await flush();
    expect(sock.sent.slice(before).map((s) => JSON.parse(s))).toStrictEqual([
      { kind: 'response', id: 9, ok: true, result: { ok: true, message: '되돌렸다' } },
    ]);

    const raw = sock.sent.length;
    const res = await request(sock, { kind: 'request', id: 10, method: 'loadPalette', params: ['x', 'hex'] });
    expect(res).toStrictEqual([{ kind: 'response', id: 10, ok: true, result: null }]);
    expect(sock.sent[raw]).toBe('{"kind":"response","id":10,"ok":true,"result":null}');
  });

  it('params가 없으면 인자 없이 부르고, 배열이 아니면 부르지 않고 ok false로 답한다', async () => {
    const { h, sock } = await connected({ summary: () => 's' });
    expect(await request(sock, { kind: 'request', id: 1, method: 'summary' })).toStrictEqual([
      { kind: 'response', id: 1, ok: true, result: 's' },
    ]);
    expect(h.calls.filter((c) => c.name === 'summary')[0]?.args).toStrictEqual([]);
    const res = await request(sock, { kind: 'request', id: 2, method: 'summary', params: { a: 1 } });
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ kind: 'response', id: 2, ok: false });
    expect(h.calls.filter((c) => c.name === 'summary')).toHaveLength(1);
  });

  it("Error('x')를 던지는 함수의 요청에는 {ok: false, error: 'x'}로 답한다. method가 'constructor', '__proto__', 'toString', 'pixelToClient', 'version'이면 api의 어떤 함수도 부르지 않고 ok false이며 error에 그 이름이 있다. JSON이 아닌 메시지와 kind가 다른 메시지에는 답하지 않고 예외도 없다", async () => {
    const own: Impl = {
      celHash: () => {
        throw new Error('x');
      },
      previewImage: () => Promise.reject(new Error('y')),
      readPixelMap: () => {
        throw 'z';
      },
      pixelToClient: () => ({ x: 0, y: 0 }),
      toString: () => 'api',
      constructor: () => 'ctor',
      ['__proto__']: () => 'proto',
    };
    const { h, sock } = await connected(own);

    expect(await request(sock, { kind: 'request', id: 1, method: 'celHash', params: [] })).toStrictEqual([
      { kind: 'response', id: 1, ok: false, error: 'x' },
    ]);
    expect(await request(sock, { kind: 'request', id: 2, method: 'previewImage', params: [] })).toStrictEqual([
      { kind: 'response', id: 2, ok: false, error: 'y' },
    ]);
    expect(await request(sock, { kind: 'request', id: 3, method: 'readPixelMap', params: [] })).toStrictEqual([
      { kind: 'response', id: 3, ok: false, error: 'z' },
    ]);

    const callsBefore = h.calls.length;
    const names = ['constructor', '__proto__', 'toString', 'pixelToClient', 'version'];
    let id = 100;
    for (const name of names) {
      id++;
      const res = await request(sock, { kind: 'request', id, method: name, params: [1, 2] });
      expect(res).toHaveLength(1);
      expect(res[0]).toMatchObject({ kind: 'response', id, ok: false });
      const r = res[0];
      const error = typeof r === 'object' && r !== null && 'error' in r ? r.error : undefined;
      expect(typeof error).toBe('string');
      expect(String(error)).toContain(name);
    }
    expect(h.calls).toHaveLength(callsBefore);

    // 메서드 이름이 문자열이 아니어도 실행하지 않는다
    const odd = await request(sock, { kind: 'request', id: 200, method: 42, params: [] });
    expect(odd[0]).toMatchObject({ kind: 'response', id: 200, ok: false });
    expect(h.calls).toHaveLength(callsBefore);

    const sentBefore = sock.sent.length;
    const ignored = [
      'not json{',
      '',
      'null',
      '42',
      '"request"',
      '[1,2]',
      JSON.stringify({ kind: 'hello', hookVersion: 2, pageUrl: 'x' }),
      JSON.stringify({ kind: 'response', id: 1, ok: true, result: 1 }),
      JSON.stringify({ kind: 'Request', id: 1, method: 'summary', params: [] }),
      JSON.stringify({ kind: 'request', method: 'summary', params: [] }),
      JSON.stringify({ kind: 'request', id: '1', method: 'summary', params: [] }),
    ];
    for (const m of ignored) expect(() => sock.handlers.onMessage(m)).not.toThrow();
    await flush();
    expect(sock.sent).toHaveLength(sentBefore);
    expect(h.calls).toHaveLength(callsBefore);
  });

  it("label 'draw_pixel_map'인 요청을 처리하면 status().lastLabel이 'draw_pixel_map'이고, label이 없으면 method 이름이다", async () => {
    const { h, sock } = await connected({ drawPixelMap: () => ({ ok: true, changed: 9 }), celHash: () => 'abc' });
    expect(h.handle.status().lastLabel).toBeNull();
    await request(sock, { kind: 'request', id: 1, method: 'drawPixelMap', params: [{}], label: 'draw_pixel_map' });
    expect(h.handle.status().lastLabel).toBe('draw_pixel_map');
    expect(h.statuses.at(-1)?.lastLabel).toBe('draw_pixel_map');
    await request(sock, { kind: 'request', id: 2, method: 'celHash', params: [] });
    expect(h.handle.status().lastLabel).toBe('celHash');
    expect(h.statuses.at(-1)).toMatchObject({ state: 'connected', lastLabel: 'celHash' });
  });
});

describe('bridge-client 끊김과 재접속', () => {
  it("connected에서 onClose가 오면 BRIDGE_NOTICES.disconnected 알림이 한 번 뜨고 state가 'waiting', 다음 재시도 지연이 1000이다. connecting 중 onClose가 오면 끊김 알림을 띄우지 않는다", async () => {
    // 연결된 상태에서 끊김
    const { h, sock } = await connected();
    sock.handlers.onClose();
    sock.handlers.onClose(); // 같은 소켓의 두 번째 닫힘은 무시한다
    const disconnected = 'Claude Code(MCP) 연결이 끊겼습니다. MCP 서버가 다시 뜨면 자동으로 연결합니다.';
    expect(noticeTexts(h.calls).filter((t) => t === disconnected)).toHaveLength(1);
    expect(noticeTexts(h.calls)).toEqual([BRIDGE_NOTICES.connected, BRIDGE_NOTICES.disconnected]);
    expect(h.handle.status()).toMatchObject({ state: 'waiting', port: 6123, connectedAt: null });
    expect(h.statuses.at(-1)?.state).toBe('waiting');
    expect(h.timers.map((t) => t.ms)).toEqual([1000]);

    // 접속 전에 두 번 실패해 간격이 4000까지 늘었어도, connected에서 끊기면 다음 지연은 1000이다
    const g = setup(new Error('아직 없음'));
    await flush();
    g.timers[0]?.fn();
    await flush();
    g.ctl.next = { available: true, port: 6123 };
    g.timers[1]?.fn();
    await flush();
    g.sockets[0]?.handlers.onOpen();
    expect(g.handle.status().state).toBe('connected');
    g.sockets[0]?.handlers.onClose();
    expect(noticeTexts(g.calls)).toEqual([BRIDGE_NOTICES.connected, BRIDGE_NOTICES.disconnected]);
    expect(g.handle.status().state).toBe('waiting');
    expect(g.timers.map((t) => t.ms)).toEqual([1000, 2000, 1000]);

    // connecting 중 끊김: 앞서 두 번 실패해 지금 간격이 4000이다
    const c = setup(new Error('아직 없음'));
    await flush();
    c.timers[0]?.fn();
    await flush();
    c.ctl.next = { available: true, port: 6123 };
    c.timers[1]?.fn();
    await flush();
    expect(c.handle.status().state).toBe('connecting');
    c.sockets[0]?.handlers.onClose();
    expect(noticeTexts(c.calls)).toEqual([]);
    expect(c.handle.status().state).toBe('waiting');
    expect(c.timers.map((t) => t.ms)).toEqual([1000, 2000, 4000]);
  });

  it('끊긴 뒤 재시도로 새 소켓에 다시 접속하고, 이전 소켓의 늦은 사건은 무시한다. 그 뒤 실패하면 간격이 2000으로 늘어난다', async () => {
    const { h, sock } = await connected({ summary: () => 'S' });
    sock.handlers.onClose();
    h.timers[0]?.fn();
    await flush();
    expect(h.fetchStatus).toHaveBeenCalledTimes(2);
    expect(h.sockets).toHaveLength(2);
    const second = h.sockets[1];
    if (second === undefined) throw new Error('새 소켓 없음');
    second.handlers.onOpen();
    expect(h.handle.status().state).toBe('connected');
    expect(noticeTexts(h.calls)).toEqual([BRIDGE_NOTICES.connected, BRIDGE_NOTICES.disconnected, BRIDGE_NOTICES.connected]);

    // 이전 소켓의 사건
    const oldSent = sock.sent.length;
    sock.handlers.onOpen();
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 1, method: 'summary', params: [] }));
    sock.handlers.onClose();
    await flush();
    expect(sock.sent).toHaveLength(oldSent);
    expect(h.calls.filter((c) => c.name === 'summary')).toHaveLength(0);
    expect(h.handle.status().state).toBe('connected');
    expect(noticeTexts(h.calls)).toHaveLength(3);

    // 새 소켓은 요청에 답한다
    expect(await request(second, { kind: 'request', id: 2, method: 'summary', params: [] })).toStrictEqual([
      { kind: 'response', id: 2, ok: true, result: 'S' },
    ]);

    // 다시 끊기고 서버가 없으면 1000 → 2000
    second.handlers.onClose();
    h.ctl.next = { available: false, port: 6123 };
    h.timers[1]?.fn();
    await flush();
    expect(h.timers.map((t) => t.ms)).toEqual([1000, 1000, 2000]);
  });

  it('createSocket이 던지면 연결 실패로 보고 지금 간격으로 다시 시도한다', async () => {
    const h = setup({ available: true, port: 6123 });
    h.createSocket.mockImplementationOnce(() => {
      throw new Error('잘못된 주소');
    });
    await flush();
    expect(h.handle.status().state).toBe('waiting');
    expect(h.timers.map((t) => t.ms)).toEqual([1000]);
    expect(noticeTexts(h.calls)).toEqual([]);
  });
});

describe('bridge-client stop', () => {
  it("stop() 뒤 state가 'idle'이고, 잡아 둔 타이머 함수·소켓 사건을 실행해도 fetchStatus·createSocket·api 함수가 더 불리지 않으며 끊김 알림도 없다", async () => {
    // 연결된 상태에서 멈춤
    const { h, sock } = await connected({ summary: () => 'S' });
    const callsBefore = h.calls.length;
    h.handle.stop();
    expect(h.handle.status()).toStrictEqual({ state: 'idle', port: 6123, lastLabel: null, connectedAt: null });
    expect(h.statuses.at(-1)?.state).toBe('idle');
    expect(sock.closed).toBe(1);
    const sentBefore = sock.sent.length;
    sock.handlers.onOpen();
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 1, method: 'summary', params: [] }));
    sock.handlers.onClose();
    for (const t of h.timers) t.fn();
    await flush();
    expect(h.fetchStatus).toHaveBeenCalledTimes(1);
    expect(h.createSocket).toHaveBeenCalledTimes(1);
    expect(h.calls).toHaveLength(callsBefore);
    expect(noticeTexts(h.calls)).toEqual([BRIDGE_NOTICES.connected]);
    expect(sock.sent).toHaveLength(sentBefore);
    expect(h.timers).toHaveLength(0);
    expect(h.handle.status().state).toBe('idle');

    // 재시도 타이머가 걸린 상태에서 멈춤
    const w = setup({ available: false, port: 5199 });
    await flush();
    expect(w.timers).toHaveLength(1);
    w.handle.stop();
    expect(w.timers[0]?.cleared).toBe(true);
    w.timers[0]?.fn();
    await flush();
    expect(w.fetchStatus).toHaveBeenCalledTimes(1);
    expect(w.handle.status().state).toBe('idle');

    // 상태 조회 중에 멈춤
    const gate = deferred<BridgeDevStatus>();
    const p = setup(gate);
    p.handle.stop();
    gate.resolve({ available: true, port: 6123 });
    await flush();
    expect(p.createSocket).not.toHaveBeenCalled();
    expect(p.timers).toHaveLength(0);
    expect(p.handle.status().state).toBe('idle');

    // 접속 중(connecting)에 멈춤
    const c = setup({ available: true, port: 6123 });
    await flush();
    const cs = c.sockets[0];
    if (cs === undefined) throw new Error('소켓 없음');
    c.handle.stop();
    expect(cs.closed).toBe(1);
    cs.handlers.onOpen();
    cs.handlers.onClose();
    expect(cs.sent).toEqual([]);
    expect(c.calls).toEqual([]);
    expect(c.timers).toHaveLength(0);
    expect(c.handle.status().state).toBe('idle');
  });

  it('처리 중인 요청의 결과가 stop 뒤에 나오면 보내지 않는다', async () => {
    const gate = deferred<string>();
    const { h, sock } = await connected({ readPixelMap: () => gate.promise });
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 5, method: 'readPixelMap', params: [] }));
    await flush();
    const sentBefore = sock.sent.length;
    h.handle.stop();
    gate.resolve('rows');
    await flush();
    expect(sock.sent).toHaveLength(sentBefore);
  });
});

// ── (개정 6) 사람 획 대기 ──

/** 실행하지도 지우지도 않은 타이머 */
const pendingTimers = (h: Harness): FakeTimer[] => h.timers.filter((t) => !t.cleared && !t.fired);

/** 타이머 하나를 실행한 것으로 표시하고 부른다 */
function fire(t: FakeTimer | undefined): void {
  if (t === undefined) throw new Error('실행할 타이머가 없다');
  t.fired = true;
  t.fn();
}

/** 걸려 있는 확인 타이머(연결된 뒤에는 재시도 타이머가 없으므로 남은 타이머가 확인 타이머다) 하나를 실행한다 */
async function firePoll(h: Harness): Promise<void> {
  const list = pendingTimers(h);
  expect(list.map((t) => t.ms)).toEqual([50]);
  fire(list[0]);
  await flush();
}

const sentSince = (sock: FakeSocket, from: number): unknown[] => sock.sent.slice(from).map((s) => JSON.parse(s));

const callNames = (calls: readonly ApiCall[], from: number): string[] => calls.slice(from).map((c) => c.name);

const BUSY_TEXT =
  '사용자가 브라우저 탭에서 그리는 중(캔버스를 누른 채)이라 8초 동안 기다렸지만 끝나지 않아 실행하지 않았다. 잠시 뒤 같은 도구를 다시 부른다.';

const DRAW_ARG = { rows: ['K'], legend: { K: '#080808' } };

describe('bridge-client 사람 획 대기(개정 6)', () => {
  it('isBusy 없이 start한 기존 bridge-client 테스트가 모두 그대로 통과한다(요청을 바로 실행): isBusy·now 없이 시작하면 drawPixelMap·run 요청을 받는 즉시 부르고 확인 타이머를 걸지 않는다', async () => {
    const { h, sock } = await connected({ drawPixelMap: () => ({ ok: true, changed: 1 }) });
    const mark = h.calls.length;
    expect(await request(sock, { kind: 'request', id: 1, method: 'drawPixelMap', params: [DRAW_ARG] })).toStrictEqual([
      { kind: 'response', id: 1, ok: true, result: { ok: true, changed: 1 } },
    ]);
    expect(await request(sock, { kind: 'request', id: 2, method: 'run', params: [{ type: 'edit.undo' }] })).toStrictEqual([
      { kind: 'response', id: 2, ok: true, result: { ok: true } },
    ]);
    expect(callNames(h.calls, mark)).toEqual(['drawPixelMap', 'run']);
    expect(h.timers).toHaveLength(0);
  });

  it('isBusy()가 true인 동안 drawPixelMap 요청은 api.drawPixelMap이 불리지 않고 응답도 없다. 그 사이 받은 summary 요청(줄이 비어 있을 때)은 바로 답한다. isBusy()를 false로 바꾸고 확인 타이머(지연 BRIDGE_BUSY_POLL_MS)를 실행하면 api.drawPixelMap이 불리고 응답이 간다', async () => {
    let pressing = true;
    const { h, sock } = await connected(
      { summary: () => 'S', drawPixelMap: () => ({ ok: true, changed: 1 }) },
      { isBusy: () => pressing, now: () => 0 },
    );
    // 줄이 비어 있으면 읽기는 누르는 중에도 바로 답한다
    expect(await request(sock, { kind: 'request', id: 1, method: 'summary', params: [] })).toStrictEqual([
      { kind: 'response', id: 1, ok: true, result: 'S' },
    ]);
    expect(pendingTimers(h)).toEqual([]);

    // 쓰기는 줄에서 기다린다. 최근 작업 표시도 실행할 때까지 바뀌지 않는다
    const mark = h.calls.length;
    const sent = sock.sent.length;
    const statusCount = h.statuses.length;
    sock.handlers.onMessage(
      JSON.stringify({ kind: 'request', id: 2, method: 'drawPixelMap', params: [DRAW_ARG], label: 'draw_pixel_map' }),
    );
    await flush();
    expect(callNames(h.calls, mark)).toEqual([]);
    expect(sock.sent).toHaveLength(sent);
    expect(h.handle.status().lastLabel).toBe('summary');
    expect(h.statuses).toHaveLength(statusCount);
    expect(pendingTimers(h).map((t) => t.ms)).toEqual([50]);

    // 아직 누르는 중이면 확인해도 실행하지 않고 다음 확인을 하나 건다
    await firePoll(h);
    expect(callNames(h.calls, mark)).toEqual([]);
    expect(sock.sent).toHaveLength(sent);
    expect(pendingTimers(h).map((t) => t.ms)).toEqual([50]);

    // 손을 떼면 다음 확인에서 실행하고 답한다
    pressing = false;
    await firePoll(h);
    expect(h.calls.slice(mark)).toStrictEqual([{ name: 'drawPixelMap', args: [{ rows: ['K'], legend: { K: '#080808' } }] }]);
    expect(sentSince(sock, sent)).toStrictEqual([{ kind: 'response', id: 2, ok: true, result: { ok: true, changed: 1 } }]);
    expect(h.handle.status().lastLabel).toBe('draw_pixel_map');
    expect(h.statuses.at(-1)?.lastLabel).toBe('draw_pixel_map');
    // 줄이 비면 확인 타이머를 더 걸지 않는다
    expect(pendingTimers(h)).toEqual([]);

    // 손을 뗀 상태에서 줄이 비어 있으면 쓰기도 바로 실행한다
    expect(await request(sock, { kind: 'request', id: 3, method: 'drawPixelMap', params: [DRAW_ARG] })).toStrictEqual([
      { kind: 'response', id: 3, ok: true, result: { ok: true, changed: 1 } },
    ]);
    expect(pendingTimers(h)).toEqual([]);
  });

  it('isBusy()가 true일 때 run(id 1)·summary(id 2)·drawPixelMap(id 3)을 차례로 받으면 셋 다 답하지 않는다(summary는 앞에 기다리는 run이 있어 뒤에 선다). isBusy()를 false로 바꾼 뒤 확인 한 번에 api 호출 순서가 run, summary, drawPixelMap이고 응답 id 순서가 1, 2, 3이다', async () => {
    let pressing = true;
    const { h, sock } = await connected(
      {
        run: (a) => Promise.resolve(isNotice(a) ? { ok: true } : { ok: true, message: '되돌렸다' }),
        summary: () => ({ undoDepth: 0 }),
        drawPixelMap: () => ({ ok: true, changed: 1 }),
      },
      { isBusy: () => pressing, now: () => 0 },
    );
    const mark = h.calls.length;
    const sent = sock.sent.length;
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 1, method: 'run', params: [{ type: 'edit.undo' }] }));
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 2, method: 'summary', params: [] }));
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 3, method: 'drawPixelMap', params: [DRAW_ARG] }));
    await flush();
    expect(sock.sent).toHaveLength(sent);
    expect(callNames(h.calls, mark)).toEqual([]);
    // 확인 타이머는 하나만 건다
    expect(pendingTimers(h).map((t) => t.ms)).toEqual([50]);

    pressing = false;
    await firePoll(h);
    expect(callNames(h.calls, mark)).toEqual(['run', 'summary', 'drawPixelMap']);
    expect(h.calls[mark]?.args).toStrictEqual([{ type: 'edit.undo' }]);
    const replies = sentSince(sock, sent);
    expect(replies.map((r) => (isRecordLike(r) ? r.id : null))).toEqual([1, 2, 3]);
    expect(replies).toStrictEqual([
      { kind: 'response', id: 1, ok: true, result: { ok: true, message: '되돌렸다' } },
      { kind: 'response', id: 2, ok: true, result: { undoDepth: 0 } },
      { kind: 'response', id: 3, ok: true, result: { ok: true, changed: 1 } },
    ]);
    expect(pendingTimers(h)).toEqual([]);
  });

  it('가짜 now로: isBusy()가 계속 true일 때 받은 drawPixelMap은 받은 지 BRIDGE_BUSY_WAIT_MS 미만인 확인에서는 답하지 않고, 넘긴 뒤 확인에서 {ok: false, error: BRIDGE_BUSY_MESSAGE}로 답하며 api.drawPixelMap은 한 번도 불리지 않는다. 그 뒤 줄이 비면 새로 받은 summary는 바로 답한다', async () => {
    let clock = 1000;
    const { h, sock } = await connected(
      { summary: () => 'S', drawPixelMap: () => ({ ok: true, changed: 1 }) },
      { isBusy: () => true, now: () => clock },
    );
    const mark = h.calls.length;
    const sent = sock.sent.length;
    sock.handlers.onMessage(
      JSON.stringify({ kind: 'request', id: 1, method: 'drawPixelMap', params: [DRAW_ARG], label: 'draw_pixel_map' }),
    );
    await flush();

    clock = 1050;
    await firePoll(h);
    clock = 8999; // 받은 지 7999ms
    await firePoll(h);
    expect(sock.sent).toHaveLength(sent);
    expect(callNames(h.calls, mark)).toEqual([]);

    clock = 9001; // 받은 지 8001ms
    await firePoll(h);
    expect(sentSince(sock, sent)).toStrictEqual([{ kind: 'response', id: 1, ok: false, error: BUSY_TEXT }]);
    const reply = sentSince(sock, sent)[0];
    expect(isRecordLike(reply) ? String(reply.error) : '').toContain('그리는 중');
    expect(callNames(h.calls, mark)).toEqual([]);
    // 실행하지 않은 요청은 최근 작업 표시를 바꾸지 않는다
    expect(h.handle.status().lastLabel).toBeNull();
    expect(pendingTimers(h)).toEqual([]);

    // 줄이 비었으므로 누르는 중이어도 읽기는 바로 답한다
    expect(await request(sock, { kind: 'request', id: 2, method: 'summary', params: [] })).toStrictEqual([
      { kind: 'response', id: 2, ok: true, result: 'S' },
    ]);
    expect(h.calls.some((c) => c.name === 'drawPixelMap')).toBe(false);
  });

  it('누르는 중에 기다리는 쓰기 요청 뒤에 선 읽기 요청은, 앞 요청이 대기 시간을 넘겨 실패로 답한 같은 확인에서 실행된다', async () => {
    let clock = 0;
    const { h, sock } = await connected(
      { summary: () => 'S', drawPixelMap: () => ({ ok: true, changed: 1 }) },
      { isBusy: () => true, now: () => clock },
    );
    const mark = h.calls.length;
    const sent = sock.sent.length;
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 1, method: 'drawPixelMap', params: [DRAW_ARG] }));
    clock = 100;
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 2, method: 'summary', params: [] }));
    await flush();
    await firePoll(h);
    expect(sock.sent).toHaveLength(sent);

    clock = 8100;
    await firePoll(h);
    expect(sentSince(sock, sent)).toStrictEqual([
      { kind: 'response', id: 1, ok: false, error: BUSY_TEXT },
      { kind: 'response', id: 2, ok: true, result: 'S' },
    ]);
    expect(callNames(h.calls, mark)).toEqual(['summary']);
    expect(pendingTimers(h)).toEqual([]);
  });

  it("줄에 기다리는 요청이 있을 때 onClose가 오면 그 요청에는 답하지 않고, 다시 연결한 새 소켓에 옛 요청의 응답이 가지 않으며, isBusy()를 false로 바꿔도 옛 요청의 훅 함수가 불리지 않는다. stop() 뒤 남은 타이머가 없다(가짜 timers 기록). 허용되지 않은 method('constructor')는 isBusy()가 true여도 바로 오류로 답한다", async () => {
    let pressing = true;
    const { h, sock } = await connected(
      { drawPixelMap: () => ({ ok: true, changed: 1 }), constructor: () => 'ctor' },
      { isBusy: () => pressing, now: () => 0 },
    );
    const mark = h.calls.length;
    const sent = sock.sent.length;
    sock.handlers.onMessage(JSON.stringify({ kind: 'request', id: 1, method: 'drawPixelMap', params: [DRAW_ARG] }));
    await flush();
    const poll = pendingTimers(h)[0];
    expect(poll?.ms).toBe(50);

    // 허용되지 않은 함수는 줄에 기다리는 요청이 있고 누르는 중이어도 바로 오류로 답한다
    const refused = await request(sock, { kind: 'request', id: 2, method: 'constructor', params: [] });
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ kind: 'response', id: 2, ok: false });
    expect(isRecordLike(refused[0]) ? String(refused[0].error) : '').toContain('constructor');
    expect(callNames(h.calls, mark)).toEqual([]);

    // 끊기면 줄을 답 없이 버리고 확인 타이머를 지운다
    sock.handlers.onClose();
    expect(poll?.cleared).toBe(true);
    expect(sentSince(sock, sent)).toHaveLength(1);

    // 재시도로 새 소켓에 다시 접속한다
    const retry = pendingTimers(h);
    expect(retry.map((t) => t.ms)).toEqual([1000]);
    fire(retry[0]);
    await flush();
    const second = h.sockets[1];
    if (second === undefined) throw new Error('새 소켓 없음');
    second.handlers.onOpen();
    expect(h.handle.status().state).toBe('connected');

    // 손을 떼고, 지운 확인 타이머 함수가 늦게 불려도 옛 요청을 실행하지 않는다
    pressing = false;
    poll?.fn();
    for (const t of pendingTimers(h)) fire(t);
    await flush();
    expect(h.calls.some((c) => c.name === 'drawPixelMap')).toBe(false);
    expect(second.sent.map((s) => JSON.parse(s))).toStrictEqual([{ kind: 'hello', hookVersion: 2, pageUrl: PAGE_URL }]);
    expect(sentSince(sock, sent)).toHaveLength(1);

    // 새 소켓에서 다시 줄에 넣은 뒤 멈추면 남은 타이머가 없고 요청도 실행하지 않는다
    pressing = true;
    second.handlers.onMessage(JSON.stringify({ kind: 'request', id: 3, method: 'drawPixelMap', params: [DRAW_ARG] }));
    await flush();
    const poll2 = pendingTimers(h)[0];
    expect(poll2?.ms).toBe(50);
    h.handle.stop();
    expect(pendingTimers(h)).toEqual([]);
    expect(h.timers.every((t) => t.cleared || t.fired)).toBe(true);
    pressing = false;
    poll2?.fn();
    await flush();
    expect(h.calls.some((c) => c.name === 'drawPixelMap')).toBe(false);
    expect(second.sent).toHaveLength(1);
  });

  it('isBusy()가 던지면 누르지 않은 것(false)으로 보고 쓰기 요청을 바로 실행한다', async () => {
    const { h, sock } = await connected(
      { drawPixelMap: () => ({ ok: true, changed: 1 }) },
      {
        isBusy: () => {
          throw new Error('입력 상태를 읽지 못했다');
        },
      },
    );
    expect(await request(sock, { kind: 'request', id: 1, method: 'drawPixelMap', params: [DRAW_ARG] })).toStrictEqual([
      { kind: 'response', id: 1, ok: true, result: { ok: true, changed: 1 } },
    ]);
    expect(h.timers).toHaveLength(0);
  });
});

function isRecordLike(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

describe('bridge-client 연결 표시', () => {
  it("indicatorView({state: 'connected', port: 5199, lastLabel: 'view_image', connectedAt: '…'})는 {hidden: false, state: 'connected', text: 'Claude 연결됨', title: 'MCP 브리지 127.0.0.1:5199 · 최근 작업: view_image'}다. state 'waiting'이면 hidden이 true다", () => {
    expect(
      indicatorView({ state: 'connected', port: 5199, lastLabel: 'view_image', connectedAt: '2026-10-28T01:02:03.000Z' }),
    ).toStrictEqual({
      hidden: false,
      state: 'connected',
      text: 'Claude 연결됨',
      title: 'MCP 브리지 127.0.0.1:5199 · 최근 작업: view_image',
    });
    expect(indicatorView({ state: 'waiting', port: 5199, lastLabel: 'view_image', connectedAt: null }).hidden).toBe(true);
    expect(indicatorView({ state: 'connecting', port: 5199, lastLabel: null, connectedAt: null }).hidden).toBe(true);
    expect(indicatorView({ state: 'idle', port: null, lastLabel: null, connectedAt: null })).toStrictEqual({
      hidden: true,
      state: 'idle',
      text: 'Claude 연결됨',
      title: 'MCP 브리지 127.0.0.1:? · 최근 작업: 없음',
    });
  });

  it("mountIndicator는 host 끝에 id 'pxe-mcp-status' span을 붙이고 처음에는 hidden·data-mcp-state 'idle'이며, 상태를 받으면 indicatorView 결과를 적용한다", () => {
    const attrs = new Map<string, string>();
    const el = {
      id: '',
      hidden: false,
      textContent: '',
      title: '',
      style: { marginLeft: '', color: '', fontWeight: '' },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
    };
    const children: unknown[] = ['기존 항목'];
    const created: string[] = [];
    const doc = {
      createElement: (tag: string) => {
        created.push(tag);
        return el;
      },
      getElementById: () => null,
    };
    const host = { ownerDocument: doc, append: (c: unknown) => children.push(c) };

    const update = bridgeClientApi.mountIndicator(host as unknown as HTMLElement);
    expect(created).toEqual(['span']);
    expect(children).toEqual(['기존 항목', el]);
    expect(el.id).toBe('pxe-mcp-status');
    expect(el.hidden).toBe(true);
    expect(attrs.get('data-mcp-state')).toBe('idle');
    expect(el.style).toStrictEqual({ marginLeft: 'auto', color: 'var(--pxe-accent)', fontWeight: 'bold' });

    update({ state: 'connected', port: 5199, lastLabel: 'draw_stroke', connectedAt: '2026-10-28T01:02:03.000Z' });
    expect(el.hidden).toBe(false);
    expect(el.textContent).toBe('Claude 연결됨');
    expect(el.title).toBe('MCP 브리지 127.0.0.1:5199 · 최근 작업: draw_stroke');
    expect(attrs.get('data-mcp-state')).toBe('connected');

    update({ state: 'waiting', port: 5199, lastLabel: 'draw_stroke', connectedAt: null });
    expect(el.hidden).toBe(true);
    expect(attrs.get('data-mcp-state')).toBe('waiting');
  });
});

describe('bridge-client 브라우저 어댑터', () => {
  type Listener = (ev: { data?: unknown }) => void;
  class FakeWebSocket {
    static last: FakeWebSocket | null = null;
    readonly listeners = new Map<string, Listener[]>();
    readonly sent: string[] = [];
    closeCalls = 0;
    readonly url: string;
    constructor(url: string) {
      this.url = url;
      FakeWebSocket.last = this;
    }
    addEventListener(type: string, fn: Listener): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    send(d: string): void {
      this.sent.push(d);
    }
    close(): void {
      this.closeCalls++;
    }
    fire(type: string, ev: { data?: unknown } = {}): void {
      for (const fn of this.listeners.get(type) ?? []) fn(ev);
    }
  }

  it('domSocketFactory는 open·문자열 message·close·error를 잇고 close·error 가운데 먼저 온 것에서 onClose를 한 번만 부른다', () => {
    const win = { WebSocket: FakeWebSocket } as unknown as Window;
    const log: string[] = [];
    const sock = bridgeClientApi.domSocketFactory(win)('ws://127.0.0.1:6123/', {
      onOpen: () => log.push('open'),
      onMessage: (d) => log.push('msg:' + d),
      onClose: () => log.push('close'),
    });
    const ws = FakeWebSocket.last;
    if (ws === null) throw new Error('WebSocket이 만들어지지 않았다');
    expect(ws.url).toBe('ws://127.0.0.1:6123/');
    ws.fire('open');
    ws.fire('message', { data: '{"a":1}' });
    ws.fire('message', { data: new ArrayBuffer(2) });
    ws.fire('error');
    ws.fire('close');
    ws.fire('message', { data: 'late' });
    expect(log).toEqual(['open', 'msg:{"a":1}', 'close']);
    sock.send('hi');
    sock.close();
    expect(ws.sent).toEqual(['hi']);
    expect(ws.closeCalls).toBe(1);
  });

  it('domSocketFactory: close만 와도 onClose를 한 번 부르고, WebSocket이 없는 창이면 던진다', () => {
    const win = { WebSocket: FakeWebSocket } as unknown as Window;
    let closes = 0;
    bridgeClientApi.domSocketFactory(win)('ws://127.0.0.1:1/', {
      onOpen: () => undefined,
      onMessage: () => undefined,
      onClose: () => closes++,
    });
    FakeWebSocket.last?.fire('close');
    FakeWebSocket.last?.fire('error');
    expect(closes).toBe(1);
    const bare = {} as unknown as Window;
    expect(() =>
      bridgeClientApi.domSocketFactory(bare)('ws://127.0.0.1:1/', {
        onOpen: () => undefined,
        onMessage: () => undefined,
        onClose: () => undefined,
      }),
    ).toThrow();
  });

  it("domStatusFetcher는 win.fetch(BRIDGE_STATUS_PATH, {cache: 'no-store'})로 조회하고 200이 아니거나 본문이 {available: boolean, port: number}가 아니면 거부한다", async () => {
    const seen: unknown[][] = [];
    const make = (status: number, body: () => Promise<unknown>): Window => {
      const win = {
        fetch: (...args: unknown[]) => {
          seen.push(args);
          return Promise.resolve({ status, json: body });
        },
      };
      return win as unknown as Window;
    };
    const ok = bridgeClientApi.domStatusFetcher(make(200, () => Promise.resolve({ available: true, port: 5199, extra: 1 })));
    await expect(ok()).resolves.toStrictEqual({ available: true, port: 5199 });
    expect(seen[0]).toStrictEqual(['/__pxe_mcp/status', { cache: 'no-store' }]);

    await expect(
      bridgeClientApi.domStatusFetcher(make(200, () => Promise.resolve({ available: false, port: 5199 })))(),
    ).resolves.toStrictEqual({ available: false, port: 5199 });
    await expect(
      bridgeClientApi.domStatusFetcher(make(500, () => Promise.resolve({ available: true, port: 5199 })))(),
    ).rejects.toThrow();
    await expect(
      bridgeClientApi.domStatusFetcher(make(200, () => Promise.resolve({ available: 'yes', port: 5199 })))(),
    ).rejects.toThrow();
    await expect(bridgeClientApi.domStatusFetcher(make(200, () => Promise.resolve({ available: true })))()).rejects.toThrow();
    await expect(
      bridgeClientApi.domStatusFetcher(make(200, () => Promise.resolve({ available: true, port: '5199' })))(),
    ).rejects.toThrow();
    await expect(bridgeClientApi.domStatusFetcher(make(200, () => Promise.resolve(null)))()).rejects.toThrow();
    await expect(
      bridgeClientApi.domStatusFetcher(make(200, () => Promise.reject(new SyntaxError('JSON 아님'))))(),
    ).rejects.toThrow();
  });
});

describe('bridge-client 모듈 경계', () => {
  it('Node 테스트 환경(DOM 없음)에서 이 파일을 import해도 예외가 나지 않는다. 파일에 src/mcp를 가리키는 import가 없다(파일 검색)', async () => {
    expect('window' in globalThis).toBe(false);
    expect('document' in globalThis).toBe(false);

    // 모듈 최상위에서 브라우저 전역을 읽으면 드러나도록, 읽으면 기록하고 던지는 getter로 바꾼 뒤 새로 불러온다
    const names = ['window', 'document', 'WebSocket', 'fetch'];
    const saved = names.map((n) => ({ n, d: Object.getOwnPropertyDescriptor(globalThis, n) }));
    const touched: string[] = [];
    for (const n of names) {
      Object.defineProperty(globalThis, n, {
        configurable: true,
        get() {
          touched.push(n);
          throw new Error(`모듈 최상위에서 ${n}에 접근했다`);
        },
      });
    }
    let mod: { bridgeClientApi: unknown; indicatorView: unknown } | null = null;
    try {
      vi.resetModules();
      mod = await import('./bridge-client');
    } finally {
      for (const { n, d } of saved) {
        if (d) Object.defineProperty(globalThis, n, d);
        else Reflect.deleteProperty(globalThis, n);
      }
    }
    expect(touched).toEqual([]);
    expect(mod).not.toBeNull();
    expect(typeof mod?.indicatorView).toBe('function');
    expect(typeof mod?.bridgeClientApi).toBe('object');

    const src = readFileSync(fileURLToPath(new URL('./bridge-client.ts', import.meta.url)), 'utf8');
    const specifiers = [...src.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '');
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((s) => /(^|\/)mcp(\/|$)/.test(s))).toEqual([]);
    expect(specifiers.every((s) => s === './types' || s === '../ui/types')).toBe(true);
  });
});
