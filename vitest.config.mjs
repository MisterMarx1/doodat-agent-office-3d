/** Vitest config (plain ESM — no Vite config bundler). */
export default {
  define: {
    __DEPLOY_TARGET__: JSON.stringify('local'),
    __APP_VERSION__: JSON.stringify('test'),
  },
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.mjs', 'src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    testTimeout: 20000,
    setupFiles: ['./tests/vitest.setup.ts'],
  },
};
