import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 127.0.0.1 rather than localhost: on some systems localhost resolves to IPv6 first and the proxy cannot connect.
const serverTarget = `http://127.0.0.1:${process.env.PORT || 3210}`;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // In development the game server runs on its own port; forward socket traffic to it.
    proxy: {
      '/socket.io': { target: serverTarget, ws: true },
      '/healthz': { target: serverTarget }
    }
  },
  build: {
    outDir: 'dist/client'
  }
});
