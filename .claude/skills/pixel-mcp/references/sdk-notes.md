# MCP TypeScript SDK 사용 메모

2026-10-28에 `@modelcontextprotocol/sdk` 1.32.2와 `zod` 4.6.7로 직접 실행해 확인한 내용이다. 버전이 바뀌면 설치된 패키지의 `dist/esm/server/mcp.d.ts`, `dist/esm/client/index.d.ts`를 먼저 읽고 이 문서와 다른 점을 결정 기록에 적는다.

## import 경로

| 이름 | 경로 |
| --- | --- |
| `McpServer` | `@modelcontextprotocol/sdk/server/mcp.js` |
| `StdioServerTransport` | `@modelcontextprotocol/sdk/server/stdio.js` |
| `Client` | `@modelcontextprotocol/sdk/client/index.js` |
| `StdioClientTransport` | `@modelcontextprotocol/sdk/client/stdio.js` |
| `InMemoryTransport` | `@modelcontextprotocol/sdk/inMemory.js` |
| 타입(`CallToolResult` 등) | `@modelcontextprotocol/sdk/types.js` |

`package.json`의 `exports`가 `"./*"`를 `dist/esm/*`로 연결하므로 `.js` 확장자까지 적는다.

## 서버

```ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer(
  { name: 'pixel-editor', version: '0.1.0' },
  { instructions: '좌표는 왼쪽 위 (0,0) 기준 …' }, // 클라이언트가 getInstructions()로 읽는다
);

server.registerTool(
  'layer_edit',
  {
    title: '레이어 편집',
    description: '레이어를 추가·삭제·이동·선택하거나 속성을 바꾼다. …',
    inputSchema: {                                   // zod 필드 객체(최상위는 자동으로 type: object)
      op: z.enum(['add', 'remove', 'move', 'select', 'set_props']).describe('동작'),
      layer: z.union([z.number().int().min(0), z.string()]).optional().describe('아래(0)부터 센 인덱스 또는 레이어 id'),
    },
    outputSchema: { ok: z.boolean(), revision: z.number() }, // 선택. 주면 structuredContent가 이 형식이어야 한다
    annotations: { destructiveHint: false },
  },
  async ({ op, layer }) => ({
    content: [{ type: 'text', text: JSON.stringify({ ok: true, revision: 12 }) }],
    structuredContent: { ok: true, revision: 12 },
  }),
);

await server.connect(new StdioServerTransport());
```

- 이미지 콘텐츠: `{ type: 'image', data: <base64>, mimeType: 'image/png' }`. 텍스트와 함께 `content` 배열에 넣을 수 있다.
- 실패 결과: `{ isError: true, content: [{ type: 'text', text: '…' }] }`.
- 처리 함수가 예외를 던지면 SDK가 `{ isError: true, content: [{ type: 'text', text: e.message }] }`로 바꿔 돌려준다. 프로세스는 끝나지 않는다.
- 입력이 스키마와 맞지 않으면 처리 함수가 실행되지 않고 `isError` 결과가 온다. 문구 예: `MCP error -32602: Input validation error: Invalid arguments for tool boom: Too big: expected number to be <=31 at x`. 스키마의 `min`·`max`로 막을 수 있는 범위는 스키마에 두고, 문서 크기처럼 실행 시점에 정해지는 범위는 처리 함수에서 검사해 문구를 직접 만든다.
- zod의 `.int()`만 쓰면 JSON 스키마에 `minimum: -9007199254740991` 같은 값이 들어간다. 범위가 있으면 `.min()`·`.max()`를 함께 쓴다.
- 도구 목록이 실행 중에 바뀌면 `server.sendToolListChanged()`를 부른다. 이 서버는 도구 목록을 고정하므로 쓰지 않는다.

## 테스트용 클라이언트

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
await server.connect(serverSide);
const client = new Client({ name: 'test', version: '1' });
await client.connect(clientSide);

const { tools } = await client.listTools();
const result = await client.callTool({ name: 'layer_edit', arguments: { op: 'add' } });
// result.content, result.structuredContent, result.isError
await client.close();
```

- 서버 객체 하나는 전송 하나에만 연결된다. 테스트마다 서버를 새로 만든다(서버를 만드는 함수를 계약에 둔다).
- `client.getInstructions()`로 안내문을, `client.getServerVersion()`으로 서버 이름·버전을 읽는다.

## stdio 클라이언트(실제 프로세스)

```ts
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const transport = new StdioClientTransport({ command: 'node', args: ['--import', 'tsx', 'src/mcp/server.ts'], env: { ...process.env, TSX_DISABLE_CACHE: '1' }, cwd: process.cwd(), stderr: 'pipe' });
transport.stderr?.pipe(process.stderr); // stderr: 'pipe'일 때 연결 전에 바로 받을 수 있다
await client.connect(transport);
```

`env`를 주지 않으면 안전한 일부 환경 변수만 물려준다. 서버가 특정 환경 변수를 읽어야 하면 `env: { ...process.env, PXE_MCP_PORT: '5199' }`처럼 넘긴다.
