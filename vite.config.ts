import { defineConfig } from 'vitest/config';

// 개발 서버·빌드·테스트 설정을 한 파일에 둔다.
// test.include에 _workspace/qa-probes를 함께 넣는 이유: QA 담당이 src를 건드리지 않고
// 확인용 테스트를 따로 실행하기 위해서다. npm test는 src/만 실행한다.
export default defineConfig({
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
