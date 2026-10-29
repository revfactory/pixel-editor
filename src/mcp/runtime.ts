// MCP 서버 실행(계약 src/mcp/types.ts의 McpRuntimeApi): 파일 기준 폴더, 브리지 포트, 대상 라우터, McpServer를 만들고
// stdio에 잇는다. Claude Code가 서버를 띄운 뒤 2초 안에 연결되어야 하므로 시작 때는 포트 열기와 stdio 연결만 한다.
// 헤드리스 엔진 조립은 라우터가 첫 도구 호출 때 한다.
// 끝낼 때 브리지 포트를 꼭 닫는다. 남은 프로세스가 포트를 잡고 있으면 다음 세션의 실시간 연결이 실패한다.
// stdout은 MCP 프로토콜 전용이라 로그는 모두 console.error(stderr)로 쓴다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { bridgeServerApi } from './bridge-server';
import { mcpServerFactory } from './create-server';
import { mcpFilesApi } from './files';
import { headlessTargetApi } from './headless';
import { targetRouterApi } from './router';
import { MCP_ROOT_ENV, MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TARGET_ENV } from './types';
import type { BridgeServer, McpRuntimeApi, TargetMode } from './types';

type Env = Readonly<Record<string, string | undefined>>;

/** src/mcp/의 두 단계 위. Claude Code가 어느 폴더에서 띄워도 파일 기준 폴더가 프로젝트 루트가 되게 파일 위치로 정한다 */
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 브리지 닫기가 끝나지 않아도 이 시간 뒤에는 끝낸다. 멈춘 프로세스가 포트를 잡고 남는 것보다 낫다 */
const FORCE_EXIT_MS = 3000;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** env[MCP_ROOT_ENV]가 있으면 그 경로(상대 경로는 작업 폴더 기준으로 푼다), 없거나 빈 문자열이면 프로젝트 루트 */
export function rootFromEnv(env: Env): string {
  const raw = env[MCP_ROOT_ENV];
  return raw === undefined || raw === '' ? PROJECT_ROOT : path.resolve(raw);
}

/** env[MCP_TARGET_ENV]가 auto·headless·live면 그 값, 아니면 auto */
export function targetModeFromEnv(env: Env): TargetMode {
  const raw = env[MCP_TARGET_ENV];
  return raw === 'headless' || raw === 'live' || raw === 'auto' ? raw : 'auto';
}

function bridgeState(bridge: BridgeServer): string {
  return bridge.listening()
    ? `브리지 포트 ${bridge.port()} listening`
    : `브리지 포트 ${bridge.port()} 열지 못함(${bridge.error() ?? '이유 문구 없음'})`;
}

async function run(env: Env): Promise<void> {
  const files = mcpFilesApi.create(rootFromEnv(env));
  // 포트를 열지 못해도 거부하지 않는다. 그때는 헤드리스로만 동작하고 editor_status가 이유를 알린다
  const bridge = await bridgeServerApi.start({ port: bridgeServerApi.portFromEnv(env) });
  const initialMode = targetModeFromEnv(env);

  try {
    const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create(), initialMode });
    const server = mcpServerFactory.create({ router, files });
    const transport = new StdioServerTransport();

    let stopping = false;
    const shutdown = (why: string): void => {
      if (stopping) return;
      stopping = true;
      console.error(`${MCP_SERVER_NAME} MCP 서버를 끝낸다(${why}). 브리지 포트 ${bridge.port()}를 닫는다.`);
      setTimeout(() => process.exit(0), FORCE_EXIT_MS).unref();
      bridge
        .close()
        .catch((err: unknown) => console.error(`브리지 포트를 닫지 못했다: ${errorText(err)}`))
        .finally(() => process.exit(0));
    };
    // stdin 'end'는 전송이 stdin을 읽기 시작한 뒤(connect)에 온다. 'close'는 파이프가 끊긴 경우를 받는다
    process.stdin.once('end', () => shutdown('stdin이 끝났다'));
    process.stdin.once('close', () => shutdown('stdin이 닫혔다'));
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    // 클라이언트가 먼저 사라지면 stdout 쓰기가 EPIPE로 실패한다. 처리하지 않으면 예외로 죽으며 포트를 닫지 못한다
    process.stdout.on('error', (err: unknown) => shutdown(`stdout 오류: ${errorText(err)}`));
    // connect가 이 값을 감싸 자기 처리와 함께 부른다(SDK Protocol.connect)
    transport.onclose = () => shutdown('MCP 전송이 닫혔다');

    await server.connect(transport);
  } catch (err) {
    await bridge.close().catch(() => undefined);
    throw err;
  }

  console.error(
    `${MCP_SERVER_NAME} MCP 서버 ${MCP_SERVER_VERSION} 준비: 파일 기준 폴더 ${files.root}, ${bridgeState(bridge)}, 대상 모드 ${initialMode}`,
  );
}

export const mcpRuntime: McpRuntimeApi = { run };
