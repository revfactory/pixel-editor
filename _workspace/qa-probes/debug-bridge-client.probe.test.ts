// QA 확인용(debug-bridge-client 1회차): 구현 담당 테스트와 따로 만든 가짜 의존성으로 수용 기준과 경계 조건을 다시 본다.
// src는 고치지 않는다. 실행: npx vitest run _workspace/qa-probes/debug-bridge-client.probe.test.ts
import { describe, expect, it } from 'vitest';
import { bridgeClientApi, indicatorView } from '../../src/debug/bridge-client';
import { BRIDGE_METHODS, BRIDGE_NOTICES, BRIDGE_UI } from '../../src/debug/types';
import type {
  BridgeClientStatus,
  BridgeDevStatus,
  BridgeSocketHandlers,
  BridgeTimers,
  PxeDebugApi,
} from '../../src/debug/types';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

interface Sock {
  url: string;
  h: BridgeSocketHandlers;
  sent: string[];
  closed: number;
}

function harness(script: Array<BridgeDevStatus | Error>, impl: Record<string, (...a: unknown[]) => unknown> = {}) {
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const t: BridgeTimers = {
    set(fn, ms) {
      const rec = { fn, ms, cleared: false };
      timers.push(rec);
      return rec;
    },
    clear(handle) {
      for (const r of timers) if (r === handle) r.cleared = true;
    },
  };
  const calls: { name: string; args: unknown[] }[] = [];
  const api: Record<string, unknown> = { version: 2 };
  const all = { run: () => Promise.resolve({ ok: true }), ...impl };
  for (const [name, f] of Object.entries(all)) {
    Object.defineProperty(api, name, {
      enumerable: true,
      value: (...args: unknown[]) => {
        calls.push({ name, args });
        return f(...args);
      },
    });
  }
  const sockets: Sock[] = [];
  let fetches = 0;
  const statuses: BridgeClientStatus[] = [];
  const handle = bridgeClientApi.start({
    api: api as unknown as PxeDebugApi,
    pageUrl: 'http://localhost:5180/?q=1',
    fetchStatus: () => {
      const v = script[Math.min(fetches, script.length - 1)];
      fetches++;
      return v instanceof Error ? Promise.reject(v) : Promise.resolve(v as BridgeDevStatus);
    },
    createSocket: (url, h) => {
      const s: Sock = { url, h, sent: [], closed: 0 };
      sockets.push(s);
      return { send: (d) => void s.sent.push(d), close: () => void s.closed++ };
    },
    onStatus: (s) => statuses.push(s),
    timers: t,
  });
  const notices = () =>
    calls
      .filter((c) => c.name === 'run' && (c.args[0] as { type?: string }).type === 'notice.show')
      .map((c) => c.args[0]);
  return { handle, timers, calls, sockets, statuses, fetches: () => fetches, notices };
}

async function open(impl: Record<string, (...a: unknown[]) => unknown> = {}) {
  const h = harness([{ available: true, port: 6123 }], impl);
  await tick();
  const s = h.sockets[0]!;
  s.h.onOpen();
  return { ...h, s };
}

async function ask(s: Sock, msg: unknown): Promise<unknown[]> {
  const n = s.sent.length;
  s.h.onMessage(typeof msg === 'string' ? msg : JSON.stringify(msg));
  await tick();
  await tick();
  return s.sent.slice(n).map((x) => JSON.parse(x));
}

describe('QA probe: debug-bridge-client', () => {
  it('기준1: waiting 시작, fetchStatus 1회, 사용 불가 다섯 번 → 1000·2000·4000·5000·5000, 여섯째도 5000, 소켓 없음', async () => {
    const h = harness([{ available: false, port: 5199 }]);
    expect(h.handle.status().state).toBe('waiting');
    expect(h.fetches()).toBe(1);
    for (let i = 0; i < 6; i++) {
      await tick();
      h.timers[i]!.fn();
    }
    await tick();
    expect(h.timers.slice(0, 6).map((x) => x.ms)).toEqual([1000, 2000, 4000, 5000, 5000, 5000]);
    expect(h.sockets).toHaveLength(0);
    expect(h.handle.status().state).toBe('waiting');
  });

  it('기준2: 주소·hello 첫 메시지·connected·onStatus·연결 알림', async () => {
    const h = harness([{ available: true, port: 6123 }]);
    await tick();
    expect(h.sockets.map((s) => s.url)).toEqual(['ws://127.0.0.1:6123/']);
    expect(h.handle.status().state).toBe('connecting');
    h.sockets[0]!.h.onOpen();
    expect(JSON.parse(h.sockets[0]!.sent[0]!)).toStrictEqual({ kind: 'hello', hookVersion: 2, pageUrl: 'http://localhost:5180/?q=1' });
    expect(h.handle.status().state).toBe('connected');
    expect(h.statuses.at(-1)!.state).toBe('connected');
    expect(h.notices()).toStrictEqual([{ type: 'notice.show', level: 'info', text: BRIDGE_NOTICES.connected }]);
  });

  it('기준3: summary 응답, 최상위 null만 undefined, 중첩 null 유지, Promise 대기, undefined → null', async () => {
    const { s, calls } = await open({
      summary: () => ({ w: 32 }),
      getPixel: () => null,
      stroke: () => ({ ok: true }),
      run: (a) => new Promise((r) => setTimeout(() => r({ ok: true, echo: a }), 5)),
      saveProject: () => undefined,
    });
    expect(await ask(s, { kind: 'request', id: 7, method: 'summary', params: [] })).toStrictEqual([
      { kind: 'response', id: 7, ok: true, result: { w: 32 } },
    ]);
    expect(await ask(s, { kind: 'request', id: 8, method: 'getPixel', params: [1, 2, null] })).toStrictEqual([
      { kind: 'response', id: 8, ok: true, result: null },
    ]);
    expect(calls.find((c) => c.name === 'getPixel')!.args).toStrictEqual([1, 2, undefined]);
    await ask(s, { kind: 'request', id: 9, method: 'stroke', params: ['pen', [{ x: 0, y: 0 }], { button: null }] });
    expect(calls.find((c) => c.name === 'stroke')!.args).toStrictEqual(['pen', [{ x: 0, y: 0 }], { button: null }]);
    const n = s.sent.length;
    s.h.onMessage(JSON.stringify({ kind: 'request', id: 10, method: 'run', params: [{ type: 'edit.undo' }] }));
    await tick();
    expect(s.sent.length).toBe(n);
    await new Promise((r) => setTimeout(r, 20));
    expect(JSON.parse(s.sent[n]!)).toStrictEqual({ kind: 'response', id: 10, ok: true, result: { ok: true, echo: { type: 'edit.undo' } } });
    expect(await ask(s, { kind: 'request', id: 11, method: 'saveProject', params: [] })).toStrictEqual([
      { kind: 'response', id: 11, ok: true, result: null },
    ]);
  });

  it('기준4: 오류 문구, 허용 목록 밖 이름(상속 이름 포함) 거부, 해석 불가 메시지 무시', async () => {
    const extra = ['hasOwnProperty', 'valueOf', '__defineGetter__', 'isPrototypeOf', 'pixelToClient', 'version', 'constructor', '__proto__', 'toString'];
    const impl: Record<string, (...a: unknown[]) => unknown> = {
      celHash: () => {
        throw new Error('x');
      },
    };
    for (const n of extra) if (n !== 'version') impl[n] = () => 'called';
    const { s, calls } = await open(impl);
    expect(await ask(s, { kind: 'request', id: 1, method: 'celHash', params: [] })).toStrictEqual([
      { kind: 'response', id: 1, ok: false, error: 'x' },
    ]);
    const before = calls.length;
    for (const [i, n] of extra.entries()) {
      expect(Object.hasOwn(BRIDGE_METHODS, n)).toBe(false);
      const r = (await ask(s, { kind: 'request', id: 50 + i, method: n, params: [] })) as { ok: boolean; error: string }[];
      expect(r).toHaveLength(1);
      expect(r[0]!.ok).toBe(false);
      expect(r[0]!.error).toContain(n);
    }
    expect(calls.length).toBe(before);
    const n = s.sent.length;
    for (const m of ['{', 'undefined', '{"kind":"request"}', '{"kind":"response","id":1,"ok":true}', '[]', 'true'])
      expect(() => s.h.onMessage(m)).not.toThrow();
    await tick();
    expect(s.sent.length).toBe(n);
  });

  it('기준5: label 우선, 없으면 method 이름', async () => {
    const { s, handle } = await open({ readPixelMap: () => ({ rows: [] }) });
    await ask(s, { kind: 'request', id: 1, method: 'readPixelMap', params: [], label: 'read_pixel_map' });
    expect(handle.status().lastLabel).toBe('read_pixel_map');
    await ask(s, { kind: 'request', id: 2, method: 'readPixelMap', params: [] });
    expect(handle.status().lastLabel).toBe('readPixelMap');
  });

  it('기준6: connected 끊김 알림 1회·waiting·1000, connecting 끊김은 알림 없음', async () => {
    const a = await open();
    a.s.h.onClose();
    a.s.h.onClose();
    expect(a.notices().map((n) => (n as { text: string }).text)).toEqual([BRIDGE_NOTICES.connected, BRIDGE_NOTICES.disconnected]);
    expect(a.handle.status().state).toBe('waiting');
    expect(a.timers.map((x) => x.ms)).toEqual([1000]);

    const b = harness([{ available: true, port: 6123 }]);
    await tick();
    b.sockets[0]!.h.onClose();
    expect(b.notices()).toEqual([]);
    expect(b.handle.status().state).toBe('waiting');
    expect(b.timers.map((x) => x.ms)).toEqual([1000]);
  });

  it('기준7: stop 뒤 idle, 잡아 둔 타이머·소켓 사건이 아무것도 부르지 않음', async () => {
    const a = await open({ summary: () => 1 });
    const c0 = a.calls.length;
    a.s.h.onClose(); // 재시도 타이머를 하나 잡아 둔다
    const c1 = a.calls.length; // 끊김 알림 1회
    expect(c1).toBe(c0 + 1);
    const timer = a.timers[0]!;
    a.handle.stop();
    expect(a.handle.status().state).toBe('idle');
    const f = a.fetches();
    timer.fn();
    a.s.h.onOpen();
    a.s.h.onMessage(JSON.stringify({ kind: 'request', id: 1, method: 'summary', params: [] }));
    a.s.h.onClose();
    await tick();
    expect(a.fetches()).toBe(f);
    expect(a.sockets).toHaveLength(1);
    expect(a.calls.length).toBe(c1);
  });

  it('기준8: indicatorView 값', () => {
    expect(indicatorView({ state: 'connected', port: 5199, lastLabel: 'view_image', connectedAt: '…' })).toStrictEqual({
      hidden: false,
      state: 'connected',
      text: 'Claude 연결됨',
      title: 'MCP 브리지 127.0.0.1:5199 · 최근 작업: view_image',
    });
    expect(indicatorView({ state: 'waiting', port: null, lastLabel: null, connectedAt: null }).hidden).toBe(true);
    expect(BRIDGE_UI.label).toBe('Claude 연결됨');
  });

  it('보충: 응답이 JSON으로 바뀌지 않는 결과(BigInt)도 같은 id의 ok false로 답한다', async () => {
    const { s } = await open({ summary: () => ({ n: 1n }) });
    const r = (await ask(s, { kind: 'request', id: 3, method: 'summary', params: [] })) as { id: number; ok: boolean }[];
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: 'response', id: 3, ok: false });
  });
});
