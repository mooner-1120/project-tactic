// 서버 통합 테스트: /health, 핑, 룸 접속, 서버 권위 이동
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 18000 + Math.floor(Math.random() * 1000);

test('서버: health / ping / join / 입력 기반 이동', async (t) => {
  const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
  t.after(() => srv.kill());
  await new Promise((r) => srv.stdout.on('data', (d) => { if (String(d).includes('listening')) r(); }));

  const health = await (await fetch(`http://localhost:${PORT}/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.tickRate, 30);

  const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  const msgs = [];
  const waitFor = (pred, ms = 3000) => new Promise((res, rej) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const m = msgs.find(pred);
      if (m) { clearInterval(iv); res(m); } else if (Date.now() - t0 > ms) { clearInterval(iv); rej(new Error('timeout')); }
    }, 10);
  });
  ws.on('message', (d) => msgs.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));

  ws.send(JSON.stringify({ t: 'ping', c: 123 }));
  const pong = await waitFor((m) => m.t === 'pong');
  assert.equal(pong.c, 123);

  ws.send(JSON.stringify({ t: 'join', room: 'test', name: 'tester' }));
  const welcome = await waitFor((m) => m.t === 'welcome');
  const first = await waitFor((m) => m.t === 'snap' && m.players.some((p) => p.id === welcome.id));
  const p0 = first.players.find((p) => p.id === welcome.id);

  // 앞으로(공격 스폰은 북쪽 -z 를 바라봄) 1초 이동
  for (let i = 1; i <= 30; i++) ws.send(JSON.stringify({ t: 'input', seq: i, f: 1, r: 0, yaw: 0, pitch: 0 }));
  await new Promise((r) => setTimeout(r, 1000));
  const last = msgs.filter((m) => m.t === 'snap').pop();
  const p1 = last.players.find((p) => p.id === welcome.id);
  assert.ok(p0.z - p1.z > 3, `서버가 이동을 시뮬레이션해야 함: ${p0.z} → ${p1.z}`);
  assert.equal(p1.ack, 30);
  ws.close();
});
