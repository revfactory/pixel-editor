// MCP 서버 조립(계약 src/mcp/types.ts의 McpServerFactoryApi): 안내문을 단 McpServer에 도구 묶음 다섯 개를 등록한다.
// 등록한 이름을 MCP_TOOL_NAMES와 맞춰 본다. 커버리지 표와 도구 설명이 이 목록을 기준으로 쓰였으므로,
// 묶음 하나가 도구를 빠뜨리거나 더 등록하면 Claude가 표에 있는 기능을 쓰지 못한다. 그런 서버는 시작하지 않는다.
// 이 파일은 MCP 서버가 불러오므로 표준 출력에 쓰지 않는다(stdout은 MCP 프로토콜 전용).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { toolKit } from './tool-kit';
import { docTools } from './tools-doc';
import { drawTools } from './tools-draw';
import { fileTools } from './tools-file';
import { readTools } from './tools-read';
import { structTools } from './tools-struct';
import { MCP_SERVER_INSTRUCTIONS, MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_NAMES } from './types';
import type { McpServerDeps, McpServerFactoryApi, McpToolDeps, McpToolGroup, McpToolName } from './types';

/** 등록 순서. listTools 결과도 이 순서라 MCP_TOOL_GROUPS의 묶음 순서와 같게 둔다 */
const TOOL_GROUPS: readonly McpToolGroup[] = [docTools, drawTools, structTools, readTools, fileTools];

/**
 * 등록한 이름 목록이 MCP_TOOL_NAMES와 같은 집합인지 본다. 같으면 null, 다르면 빠진 이름·중복·목록 밖 이름을 적은 문구.
 * 서버를 만들지 않고 검사할 수 있게 따로 내보낸다(테스트용)
 */
export function registrationMismatch(names: readonly string[]): string | null {
  const expected = new Set<string>(MCP_TOOL_NAMES);
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) duplicated.add(name);
    seen.add(name);
  }
  const missing = MCP_TOOL_NAMES.filter((name) => !seen.has(name));
  const extra = [...seen].filter((name) => !expected.has(name));
  const parts: string[] = [];
  if (missing.length > 0) parts.push(`빠진 도구 ${missing.join(', ')}`);
  if (duplicated.size > 0) parts.push(`두 번 등록한 도구 ${[...duplicated].join(', ')}`);
  if (extra.length > 0) parts.push(`MCP_TOOL_NAMES에 없는 도구 ${extra.join(', ')}`);
  if (parts.length === 0) return null;
  return (
    `MCP 서버 도구 등록이 계약 목록(MCP_TOOL_NAMES ${MCP_TOOL_NAMES.length}개)과 다르다: ${parts.join('; ')}. ` +
    'src/mcp/tools-*.ts의 등록 목록을 MCP_TOOL_GROUPS에 맞춘다'
  );
}

function create(deps: McpServerDeps): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { instructions: MCP_SERVER_INSTRUCTIONS },
  );
  const toolDeps: McpToolDeps = { router: deps.router, files: deps.files, kit: toolKit };
  const registered: McpToolName[] = [];
  for (const group of TOOL_GROUPS) registered.push(...group.register(server, toolDeps));
  const mismatch = registrationMismatch(registered);
  if (mismatch !== null) throw new Error(mismatch);
  return server;
}

export const mcpServerFactory: McpServerFactoryApi = { create };
