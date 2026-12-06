import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The sandbox this was developed in has no `localhost` DNS entry; binding to
  // the loopback address keeps the runner portable either way.
  server: { host: '127.0.0.1' },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts']
  }
});
