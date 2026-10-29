// QA 확인용(debug-bridge-client 1회차): 같은 웨이브의 실제 브리지 서버(src/mcp/bridge-server.ts)와
// 브리지 클라이언트(domSocketFactory 포함)를 Node ws로 이어 경계 B40·B41의 양쪽 약속이 맞는지 본다.
// ws WebSocket은 addEventListener와 문자열 MessageEvent.data를 제공하므로 브라우저 WebSocket 대신 쓸 수 있다.
// 서버가 Origin을 검사하므로 개발 서버 주소 Origin을 붙인다. src는 고치지 않는다.
// 실행: npx vitest run _workspace/qa-probes/debug-bridge-client-live.probe.test.ts
import { describe, expect, it } from 'vitest';
import { WebSocket as WsSocket } from 'ws';
import { bridgeClientApi } from '../../src/debug/bridge-client';
import { BRIDGE_NOTICES } from '../../src/debug/types';
import type { BridgeClientStatus, BridgeTimers, PxeDebugApi } from '../../src/debug/types';
import { bridgeServerApi } from '../../src/mcp/bridge-server';

class OriginWs extends WsSocket {
  constructor(url: string) {
    super(url, { origin: 'http://localhost:5180' });
  }
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('시간 초과');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('QA probe: bridge-client ↔ bridge-server 실제 연결', () => {
  it('hello 등록, 뒤쪽 undefined 잘림·label 전달, 결과·오류 왕복, 서버 종료 뒤 끊김 알림과 재시도', async () => {
    const server = await bridgeServerApi.start({ port: 0, log: () => undefined });
    expect(server.listening()).toBe(true);
    const port = server.port();

    const calls: { name: string; args: unknown[] }[] = [];
    const rec =
      (name: string, f: (...a: unknown[]) => unknown) =>
      (...args: unknown[]) => {
        calls.push({ name, args });
        return f(...args);
      };
    const api = {
      version: 2,
      summary: rec('summary', () => ({ width: 32, height: 32 })),
      getPixel: rec('getPixel', () => '#08f8f8ff'),
      loadPalette: rec('loadPalette', () => undefined),
      celHash: rec('celHash', () => {
        throw new Error('셀 지정 오류: 레이어 0~1');
      }),
      run: rec('run', () => Promise.resolve({ ok: true })),
    };

    const delays: number[] = [];
    const timers: BridgeTimers = {
      set(fn, ms) {
        delays.push(ms);
        return setTimeout(fn, 5);
      },
      clear(h) {
        clearTimeout(h as ReturnType<typeof setTimeout>);
      },
    };
    let available = true;
    const statuses: BridgeClientStatus[] = [];
    const win = { WebSocket: OriginWs } as unknown as Window;
    const handle = bridgeClientApi.start({
      api: api as unknown as PxeDebugApi,
      pageUrl: 'http://localhost:5180/',
      fetchStatus: async () => ({ available, port }),
      createSocket: bridgeClientApi.domSocketFactory(win),
      onStatus: (s) => statuses.push(s),
      timers,
    });

    try {
      await until(() => handle.status().state === 'connected' && server.tabs().length === 1);
      expect(server.tabs()[0]).toMatchObject({ pageUrl: 'http://localhost:5180/', hookVersion: 2, compatible: true });

      const target = server.target('draw_pixel_map');
      if (target === null) throw new Error('대상 없음');
      expect(await target.getPixel(1, 2)).toBe('#08f8f8ff');
      expect(await target.getPixel(3, 4, undefined)).toBe('#08f8f8ff');
      const gp = calls.filter((c) => c.name === 'getPixel').map((c) => c.args);
      expect(gp).toStrictEqual([
        [1, 2],
        [3, 4],
      ]);
      expect(handle.status().lastLabel).toBe('draw_pixel_map');

      expect(await target.summary()).toStrictEqual({ width: 32, height: 32 });
      expect(await target.loadPalette('#000000', 'hex')).toBeNull();
      await expect(target.celHash()).rejects.toThrow('셀 지정 오류: 레이어 0~1');

      // 허용 목록 밖 이름도 서버 쪽에서 Error로 받는다(서버 타입은 막지만 실행 중 방어 확인)
      const noLabel = server.target();
      if (noLabel === null) throw new Error('대상 없음');
      await noLabel.summary();
      expect(handle.status().lastLabel).toBe('summary');

      // 서버를 닫으면 탭은 끊김 알림을 한 번 띄우고 waiting으로 돌아가 1000부터 다시 센다.
      // 닫힌 포트에 소켓을 다시 열면 오류·닫힘 가운데 하나로만 끊김을 받아, 알림 없이 다음 간격(2000)으로 간다.
      await server.close();
      await until(() => delays.length >= 2, 3000);
      const texts = calls
        .filter((c) => c.name === 'run')
        .map((c) => (c.args[0] as { text?: string }).text);
      expect(texts).toEqual([BRIDGE_NOTICES.connected, BRIDGE_NOTICES.disconnected]);
      expect(delays.slice(0, 2)).toEqual([1000, 2000]);
      available = false;
      await until(() => delays.length >= 3, 3000);
      expect(delays[2]).toBe(4000);
      expect(handle.status().state).toBe('waiting');
    } finally {
      handle.stop();
      await server.close();
    }
    expect(handle.status().state).toBe('idle');
  });
});
