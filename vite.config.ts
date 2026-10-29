import { defineConfig } from 'vitest/config';
import { devStatusApi } from './src/mcp/dev-status';

// 개발 서버·빌드·테스트 설정을 한 파일에 둔다.
// test.include에 _workspace/qa-probes를 함께 넣는 이유: QA 담당이 src를 건드리지 않고
// 확인용 테스트를 따로 실행하기 위해서다. npm test는 src/만 실행한다.
// devStatusApi.vitePlugin(): 개발 서버(apply 'serve')에서만 /__pxe_mcp/status로 MCP 브리지 유무를 알려 준다(D44).
// 브라우저 탭은 이 경로로 서버가 떠 있는지 먼저 묻고, 있을 때만 WebSocket을 연다.
export default defineConfig({
  plugins: [devStatusApi.vitePlugin()],
  server: {
    port: 5173,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', '_workspace/qa-probes/**/*.test.ts'],
  },
});
