// Vite 개발 서버 플러그인(개정 5): 같은 출처 BRIDGE_STATUS_PATH로 MCP 브리지가 떠 있는지 알려 준다.
// 브라우저 탭이 MCP 서버 포트에 바로 WebSocket을 열면 서버가 없을 때마다 콘솔 오류가 쌓인다(D44).
// 그래서 Node 쪽에서 127.0.0.1:port BRIDGE_HEALTH_PATH를 대신 조회하고, 탭은 항상 200인 이 경로만 묻는다.
// vite.config.ts가 빌드·테스트 때도 이 파일을 불러오므로 모듈 최상위에서는 아무 일도 하지 않는다.
// stdout은 MCP 프로토콜 전용이라 이 폴더 코드는 console.log를 쓰지 않는다.
import { Buffer } from 'node:buffer';
import { request } from 'node:http';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { BRIDGE_HEALTH_PATH, BRIDGE_HOST, BRIDGE_STATUS_PATH } from '../debug/types';
import type { BridgeDevStatus } from '../debug/types';
import { bridgeServerApi } from './bridge-server';
import { DEV_STATUS_PROBE_TIMEOUT_MS } from './types';
import type { BridgeHealth, DevStatusApi } from './types';

/** 상태 응답이 이보다 크면 브리지가 아니다. 다른 프로그램이 큰 본문을 보내도 메모리를 잡아 두지 않는다 */
const MAX_HEALTH_BYTES = 4096;

const HEALTH_NAME: BridgeHealth['name'] = 'pixel-editor-mcp';

type Env = Readonly<Record<string, string | undefined>>;

/** 처리 함수가 읽는 요청의 최소 모양. connect의 IncomingMessage가 이 모양을 만족한다 */
export interface DevStatusRequest {
  readonly method?: string | undefined;
}

/** 처리 함수가 쓰는 응답의 최소 모양. node:http ServerResponse가 이 모양을 만족한다 */
export interface DevStatusResponse {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body: string): unknown;
}

/** connect 미들웨어 모양. 응답을 다 쓰면 끝나는 Promise를 돌려준다(거부하지 않는다) */
export type DevStatusHandler = (
  req: DevStatusRequest,
  res: DevStatusResponse,
  next: (err?: unknown) => void,
) => Promise<void>;

/** configureServer가 쓰는 개발 서버의 최소 모양. ViteDevServer가 이 모양을 만족한다 */
export interface DevStatusServer {
  readonly middlewares: {
    use(path: string, handler: DevStatusHandler): unknown;
  };
}

/** devStatusApi.vitePlugin이 돌려주는 플러그인. Vite Plugin 타입에 그대로 들어간다 */
export interface DevStatusPlugin {
  readonly name: 'pxe-mcp-status';
  readonly apply: 'serve';
  configureServer(server: DevStatusServer): void;
}

function isPort(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/** 본문이 BridgeHealth JSON(name 'pixel-editor-mcp')이면 true */
function isBridgeHealth(text: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return false;
  }
  return typeof value === 'object' && value !== null && 'name' in value && value.name === HEALTH_NAME;
}

function probe(port: number, timeoutMs: number = DEV_STATUS_PROBE_TIMEOUT_MS): Promise<boolean> {
  if (!isPort(port)) return Promise.resolve(false);
  const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEV_STATUS_PROBE_TIMEOUT_MS;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let req: ClientRequest | null = null;
    // 연결·응답·본문 전체에 걸친 제한 시간. node:http의 timeout 옵션은 유휴 시간이라 전체를 막지 못한다
    const timer = setTimeout(() => finish(false), limit);
    function finish(value: boolean): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // agent: false라 연결을 재사용하지 않는다. 끝난 뒤 바로 끊어 포트를 붙잡지 않게 한다
      req?.destroy();
      resolve(value);
    }
    const onResponse = (res: IncomingMessage): void => {
      res.on('error', () => finish(false));
      if (res.statusCode !== 200) {
        finish(false);
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer | string) => {
        const part = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        size += part.length;
        if (size > MAX_HEALTH_BYTES) {
          finish(false);
          return;
        }
        chunks.push(part);
      });
      res.on('end', () => finish(isBridgeHealth(Buffer.concat(chunks).toString('utf8'))));
    };
    try {
      req = request(
        {
          host: BRIDGE_HOST,
          port,
          path: BRIDGE_HEALTH_PATH,
          method: 'GET',
          agent: false,
          headers: { Accept: 'application/json' },
        },
        onResponse,
      );
    } catch {
      finish(false);
      return;
    }
    // 연결 거부(서버 없음)·끊김은 모두 false. 거부하지 않는다
    req.on('error', () => finish(false));
    req.end();
  });
}

/** BRIDGE_STATUS_PATH 처리 함수. probeFn은 테스트가 바꿔 끼울 수 있게 받는다 */
export function createStatusHandler(env?: Env, probeFn: (port: number) => Promise<boolean> = probe): DevStatusHandler {
  return async (req, res, next) => {
    if (req.method !== 'GET') {
      next();
      return;
    }
    try {
      // 요청마다 읽는다. 플러그인을 만든 뒤 PXE_MCP_PORT가 바뀌어도 그 값을 따른다
      const port = bridgeServerApi.portFromEnv(env ?? process.env);
      let available = false;
      try {
        available = (await probeFn(port)) === true;
      } catch {
        available = false;
      }
      const body: BridgeDevStatus = { available, port };
      // 서버 유무와 관계없이 200이다. 실패 상태 코드는 브라우저 콘솔에 오류로 남는다(D44)
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(body));
    } catch (err) {
      // connect는 돌려준 Promise를 기다리지 않는다. 처리하지 않은 거부가 개발 서버를 끝내지 않게 넘긴다
      next(err);
    }
  };
}

/** apply 'serve' 플러그인이라 vite build에는 들어가지 않는다 */
export function createDevStatusPlugin(env?: Env): DevStatusPlugin {
  return {
    name: 'pxe-mcp-status',
    apply: 'serve',
    configureServer(server: DevStatusServer): void {
      server.middlewares.use(BRIDGE_STATUS_PATH, createStatusHandler(env));
    },
  };
}

export const devStatusApi: DevStatusApi = {
  vitePlugin: createDevStatusPlugin,
  probe,
};
