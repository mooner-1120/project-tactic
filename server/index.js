// PROJECT TACTIC 게임 서버 — Render Web Service 배포용 (기획서 13.2)
// - 빌드된 클라이언트(dist/) 정적 서빙
// - GET /health 헬스체크
// - WebSocket /ws : 핑, 로비/룸, 서버 권위 매치 시뮬레이션 (30tick)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Room, TICK_RATE } from './room.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, '../dist');
const PORT = Number(process.env.PORT) || 8080;
const VERSION = process.env.RENDER_GIT_COMMIT?.slice(0, 7) || 'dev';
const MAX_MSG_BYTES = 16 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

const rooms = new Map();
const startedAt = Date.now();
let tickMs = 0;

function getRoom(id) {
  const key = String(id || 'lobby').slice(0, 32).replace(/[^\w-]/g, '') || 'lobby';
  let r = rooms.get(key);
  if (!r) { r = new Room(key); rooms.set(key, r); }
  return r;
}

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://x');
  let file = path.normalize(path.join(DIST, decodeURIComponent(url.pathname)));
  if (!file.startsWith(DIST)) { res.writeHead(403); res.end(); return; }
  fs.stat(file, (err, st) => {
    if (!err && st.isDirectory()) file = path.join(file, 'index.html');
    else if (err) file = path.join(DIST, 'index.html'); // SPA 폴백
    fs.readFile(file, (err2, data) => {
      if (err2) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('클라이언트가 빌드되지 않았습니다. npm run build 를 먼저 실행하세요.');
        return;
      }
      const ext = path.extname(file);
      const cache = file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': cache });
      res.end(data);
    });
  });
}

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url.startsWith('/health?')) {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({
      ok: true, version: VERSION, uptime: Math.round((Date.now() - startedAt) / 1000),
      clients: wss.clients.size, rooms: rooms.size, tickRate: TICK_RATE, tickMs: +tickMs.toFixed(3),
    }));
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  serveStatic(req, res);
});

const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: false, maxPayload: MAX_MSG_BYTES });

wss.on('connection', (ws, req) => {
  req.socket.setNoDelay(true); // Nagle 비활성화 (TCP_NODELAY)
  ws.isAlive = true;
  ws.room = null;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.t) {
      case 'ping':
        ws.send(JSON.stringify({ t: 'pong', c: msg.c, s: Date.now(), clients: wss.clients.size }));
        break;
      case 'join': {
        if (ws.room) return;
        const room = getRoom(msg.room);
        if (room.full) { ws.send(JSON.stringify({ t: 'error', reason: 'room_full' })); return; }
        const name = String(msg.name || 'player').trim().slice(0, 16) || 'player';
        ws.room = room;
        room.join(ws, name);
        break;
      }
      default:
        if (ws.room) ws.room.onMessage(ws, msg);
        break;
    }
  });
  ws.on('close', () => {
    if (!ws.room) return;
    ws.room.leave(ws);
    if (ws.room.size === 0) rooms.delete(ws.room.id);
  });
});

// 게임 루프: 룸마다 시뮬레이션 후 스냅샷 전송.
// setInterval은 밀릴 수 있으므로 실제 경과 시간만큼 고정 틱을 따라잡는다.
const DT = 1 / TICK_RATE;
let acc = 0, lastLoop = performance.now();
setInterval(() => {
  const nowMs = performance.now();
  acc = Math.min(acc + (nowMs - lastLoop) / 1000, DT * 5);
  lastLoop = nowMs;
  if (acc < DT) return;
  acc -= DT;
  const t0 = performance.now();
  for (const room of rooms.values()) {
    try { room.step(DT); } catch (err) { console.error(`[room ${room.id}]`, err); }
  }
  tickMs = performance.now() - t0;
}, 1000 / TICK_RATE / 2);

// 끊긴 연결 정리
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);

// Render 재배포 시 SIGTERM → 클라이언트에 알리고 종료
function shutdown() {
  for (const ws of wss.clients) {
    try { ws.send(JSON.stringify({ t: 'server_shutdown' })); ws.close(1001); } catch { /* 무시 */ }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, () => {
  console.log(`[tactic] server listening on :${PORT} (tick ${TICK_RATE}Hz, dist=${fs.existsSync(DIST) ? 'ok' : 'missing'})`);
});
