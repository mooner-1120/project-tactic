import { defineConfig } from 'vite';

export default defineConfig({
  build: { outDir: 'dist', chunkSizeWarningLimit: 1200 },
  server: {
    port: 5173,
    proxy: {
      // npm run dev:server 로 띄운 게임 서버(WebSocket)로 프록시
      '/ws': { target: 'ws://localhost:8080', ws: true },
      '/health': 'http://localhost:8080',
    },
  },
});
