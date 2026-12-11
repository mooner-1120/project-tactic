// 서버 통합 테스트: /health, 핑, 로비, 매치 시작, 서버 권위 이동, 숨김 정보, 접속 종료 → 봇 대체
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 18000 + Math.floor(Math.random() * 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  const msgs = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d)));
  const waitFor = (pred, ms = 4000) => new Promise((res, rej) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const m = msgs.findLast ? msgs.findLast(pred) : [...msgs].reverse().find(pred);
      if (m) { clearInterval(iv); res(m); } else if (Date.now() - t0 > ms) { clearInterval(iv); rej(new Error('timeout')); }
    }, 10);
  });
  const send = (o) => ws.send(JSON.stringify(o));
  const open = new Promise((r) => ws.on('open', r));
  return { ws, msgs, waitFor, send, open };
}

test('서버: health / ping / 로비 / 매치 / 이동 / 숨김 정보 / 이탈', async (t) => {
  const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
  t.after(() => srv.kill());
  await new Promise((r) => srv.stdout.on('data', (d) => { if (String(d).includes('listening')) r(); }));

  const health = await (await fetch(`http://localhost:${PORT}/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.tickRate, 30);

  const A = client(), B = client();
  await Promise.all([A.open, B.open]);
  A.send({ t: 'ping', c: 123 });
  assert.equal((await A.waitFor((m) => m.t === 'pong')).c, 123);

  A.send({ t: 'join', room: 'test', name: 'alice' });
  const wa = await A.waitFor((m) => m.t === 'welcome');
  B.send({ t: 'join', room: 'test', name: 'bob' });
  const wb = await B.waitFor((m) => m.t === 'welcome');
  const lob = await A.waitFor((m) => m.t === 'lobby' && m.players.length === 2);
  assert.equal(lob.host, wa.id, '첫 입장자가 방장');
  assert.notEqual(lob.players[0].team, lob.players[1].team, '자동으로 팀이 나뉜다');

  B.send({ t: 'lobby', agentId: 'guard' });
  await A.waitFor((m) => m.t === 'lobby' && m.players.some((p) => p.id === wb.id && p.agentId === 'guard'));

  // 방장이 아닌 사람은 시작 불가
  B.send({ t: 'start', matchMode: 'quick' });
  await sleep(150);
  assert.ok(!B.msgs.some((m) => m.t === 'start'));

  A.send({ t: 'start', matchMode: 'quick', difficulty: 'easy' });
  const sa = await A.waitFor((m) => m.t === 'start');
  const sb = await B.waitFor((m) => m.t === 'start');
  assert.equal(sa.actors.length, 10, '빈 자리는 봇으로 5v5');
  const meA = sa.actors.find((x) => x.i === sa.you);
  const meB = sb.actors.find((x) => x.i === sb.you);
  assert.equal(meB.g, 'guard');
  assert.notEqual(meA.tm, meB.tm);

  const s0 = await A.waitFor((m) => m.t === 's' && m.me);
  assert.equal(s0.mt.ph, 'buy');
  const p0 = s0.a.find((x) => x.i === sa.you);
  // 숨김 정보: 상대 팀의 크레딧/주무기는 오지 않는다
  for (const x of s0.a) {
    if (x.tm === meA.tm) assert.ok('cr' in x, '아군 크레딧은 보임');
    else assert.ok(!('cr' in x) && !('pw' in x), '적 크레딧/주무기는 숨김');
  }

  // 실시간 속도로 입력 전송 (구매 단계에도 스폰 안에서는 이동 가능)
  const yaw = s0.a.find((x) => x.i === sa.you).yw;
  for (let i = 1; i <= 15; i++) {
    A.send({ t: 'in', c: [{ seq: i, dt: 1 / 30, f: 1, r: 0, yaw, pitch: 0 }] });
    await sleep(33);
  }
  await sleep(200);
  const s1 = A.msgs.filter((m) => m.t === 's').pop();
  const p1 = s1.a.find((x) => x.i === sa.you);
  assert.equal(s1.me.ack, 15);
  const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  assert.ok(moved > 1, `서버가 입력대로 이동시켜야 함 (${moved.toFixed(2)}m)`);

  // 스피드핵: 큰 dt를 몰아서 보내도 실제 경과 시간 이상 움직이지 않음
  const before = A.msgs.filter((m) => m.t === 's').pop().a.find((x) => x.i === sa.you);
  A.send({ t: 'in', c: Array.from({ length: 30 }, (_, k) => ({ seq: 100 + k, dt: 0.1, f: -1, r: 0, yaw, pitch: 0 })) });
  await sleep(120);
  const after = A.msgs.filter((m) => m.t === 's').pop().a.find((x) => x.i === sa.you);
  assert.ok(Math.hypot(after.x - before.x, after.z - before.z) < 3.5, '한 번에 보낸 3초 분량 입력은 잘린다');

  // 구매 (서버 권위)
  const cr0 = A.msgs.filter((m) => m.t === 's').pop().me.cr;
  A.send({ t: 'buy', id: 'armorLight' });
  await sleep(150);
  const sBuy = A.msgs.filter((m) => m.t === 's').pop();
  assert.ok(sBuy.me.cr < cr0 && sBuy.me.ar > 0, '방어구 구매가 반영됨');

  // 이탈 → 봇 대체, 매치는 계속
  B.ws.close();
  const lob2 = await A.waitFor((m) => m.t === 'lobby' && m.players.length === 1);
  assert.equal(lob2.state, 'match');
  await sleep(100);
  const s2 = A.msgs.filter((m) => m.t === 's').pop();
  const bobActor = s2.a.find((x) => x.i === sb.you);
  assert.ok(!(bobActor.f & 8), '나간 플레이어 자리는 봇(human 플래그 해제)');
  A.ws.close();
});
