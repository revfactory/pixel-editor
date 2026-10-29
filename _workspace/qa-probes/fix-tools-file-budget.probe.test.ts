// fix-tools-file 항목 검증: file 묶음 도구 정의 JSON 크기를 출력한다(예산 6800).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { fileTools } from '../../src/mcp/tools-file';
import { MCP_TOOL_JSON_BUDGET } from '../../src/mcp/types';

it('file 묶음 정의 JSON 크기', async () => {
  const tmp = path.join(fileURLToPath(new URL('../../', import.meta.url)), '_workspace', 'tmp');
  mkdirSync(tmp, { recursive: true });
  const base = mkdtempSync(path.join(tmp, 'qa-budget-'));
  try {
    const router = targetRouterApi.create({ bridge: null, createHeadless: () => headlessTargetApi.create() });
    const server = new McpServer({ name: 'x', version: '1' });
    fileTools.register(server, { router, files: mcpFilesApi.create(base), kit: toolKit });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: 'c', version: '1' });
    await client.connect(b);
    const { tools } = await client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    console.error(JSON.stringify({ size, budget: MCP_TOOL_JSON_BUDGET.file, descLens: tools.map((t) => [t.name, (t.description ?? '').length]) }));
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.file);
    await client.close();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
