import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base keeps the build usable from GitHub Pages, a sub-path or a
  // file server without any configuration.
  base: './',
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:3000',
        ws: true
      }
    }
  },
  build: {
    outDir: 'dist',
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 1600
  }
});
