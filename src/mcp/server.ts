// MCP 서버 진입점. .mcp.json과 npm run mcp가 node --import tsx src/mcp/server.ts로 실행한다.
// stdout은 MCP 프로토콜 전용이다. 불러오는 코드 어딘가의 로그 한 줄이 Claude Code와의 연결을 끊으므로
// 다른 모듈을 불러오기 전에 표준 출력용 콘솔 함수를 stderr로 돌린다.
// 정적 import(타입 전용 포함)를 두지 않는다. ESM 정적 import는 이 파일 본문보다 먼저 실행되어 위의 바꾸기를 앞지른다.
console.log = (...a: unknown[]) => console.error(...a);
console.info = (...a: unknown[]) => console.error(...a);
console.debug = (...a: unknown[]) => console.error(...a);

import('./runtime')
  .then((m) => m.mcpRuntime.run(process.env))
  .catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });

// 내보내는 이름은 없다. 전역 스크립트가 아니라 모듈로 다루게 한다(isolatedModules)
export {};
