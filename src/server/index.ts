import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { attachGame } from './game.js';

const app = express();
app.disable('x-powered-by');

const httpServer = createServer(app);

// The client is served from this same origin (or through the Vite dev proxy), so
// cross-origin access is off unless CLIENT_ORIGIN lists the allowed origins.
const allowedOrigins = (process.env.CLIENT_ORIGIN ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const io = new Server(httpServer, {
  cors: allowedOrigins.length > 0 ? { origin: allowedOrigins } : undefined,
  maxHttpBufferSize: 64 * 1024
});

const game = attachGame(io);

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, rooms: game.roomCount() });
});

// Built layout: dist/server/server/index.js next to dist/client.
const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client');
if (existsSync(path.join(clientDist, 'index.html'))) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// 3210 by default: 3000 is where most other dev servers live, and a clash there leaves
// the client stuck on "connecting" with no visible error.
const port = Number(process.env.PORT || 3210);

httpServer.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `\n[게임 서버] ${port}번 포트를 다른 프로그램이 쓰고 있어 시작하지 못했습니다.\n` +
        `그 프로그램을 끄거나, 다른 포트로 실행하세요:  PORT=3333 npm run dev  (Windows PowerShell: $env:PORT=3333; npm run dev)\n`
    );
  } else {
    console.error('[게임 서버] 시작하지 못했습니다:', error);
  }
  process.exit(1);
});

httpServer.listen(port, () => {
  console.log(`[게임 서버] http://localhost:${port} 에서 실행 중`);
});
