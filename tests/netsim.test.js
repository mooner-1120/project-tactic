// 헤드리스 Sim(서버와 같은 코드) 테스트: 매치 진행, 지연 보상, 입력 검증, 스냅샷 인코딩
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, sanitizeCmd } from '../src/game/sim.js';
import { encodeTeamState, encodeMe, filterEvents } from '../src/game/netcodec.js';
import { yawPitchTo } from '../shared/math.js';

test('Sim: 봇 10명 빠른 경기가 끝까지 진행된다 (헤드리스)', () => {
  const sim = new Sim({ mode: 'match', matchMode: 'quick', difficulty: 'hard', humans: [] });
  sim.start();
  let kills = 0;
  for (let i = 0; i < 30 * 60 * 25 && !sim.over; i++) {
    sim.step(1 / 30);
    for (const e of sim.drainEvents()) if (e.k === 'kill') kills++;
  }
  assert.ok(sim.over, `매치 종료되어야 함 (score ${sim.match.score})`);
  assert.ok(Math.max(...sim.match.score) === 5);
  assert.ok(kills > 10);
  for (const a of sim.actors) assert.ok(Number.isFinite(a.pos.x) && Number.isFinite(a.pos.z));
});

test('sanitizeCmd: 범위 밖 / 이상한 값은 잘린다', () => {
  const c = sanitizeCmd({ seq: 5.7, dt: 9, f: 7, r: -3, yaw: NaN, pitch: 99, slot: 'hax', abil: 'Z', fire: 1, vt: 'x' });
  assert.deepEqual([c.seq, c.dt, c.f, c.r, c.yaw, c.pitch, c.slot, c.abil, c.fire, c.vt], [5, 0.1, 1, -1, 0, 1.5, null, null, true, null]);
  assert.equal(sanitizeCmd(null), null);
});

function rangeSim() {
  const sim = new Sim({ mode: 'range', humans: [{ key: 'p', name: 'p', team: 0, agentId: 'volt' }] });
  const p = sim.humanByKey.get('p');
  const target = sim.actors.find((a) => a.isTarget && a.home.strafe);
  return { sim, p, target };
}

test('지연 보상: 클라이언트가 보던 과거 위치를 쏘면 맞는다', () => {
  const { sim, p, target } = rangeSim();
  assert.ok(target, '움직이는 표적이 있어야 함');
  // 표적이 움직이도록 시간 진행, 그 시점(과거) 위치 기억
  sim.advance(1);
  const vt = sim.now;
  const past = target.head();
  sim.advance(0.2); // 200ms 후 (표적은 이미 다른 곳)
  const now = target.head();
  assert.ok(Math.hypot(now.x - past.x, now.z - past.z) > 0.3, '표적이 충분히 이동해야 테스트 의미가 있음');

  const aim = (pt) => { const yp = yawPitchTo(p.eye(), pt); p.yaw = yp.yaw; p.pitch = yp.pitch; };
  p.slot = 'secondary';
  p.weapon().spreadFor = () => 0; // 판정만 검사하도록 탄퍼짐 제거
  // 지연 보상 없이 과거 위치를 쏘면 빗나감
  aim(past);
  const hp0 = target.hp;
  sim.fire(p, sim.now, null);
  assert.equal(target.hp, hp0, '보상 없이는 빗나감');
  // vt를 주면 서버가 표적을 되감아 판정 → 명중, 판정 후 위치는 원래대로
  Object.assign(p.weapon(), { nextFire: 0, spray: 0, recoilPitch: 0, recoilYaw: 0 });
  sim.fire(p, sim.now, vt);
  assert.ok(target.hp < hp0 || !target.alive, '지연 보상으로 명중');
  assert.ok(Math.abs(target.head().x - now.x) < 1e-9, '되감기 후 위치 복원');
});

test('입력: 스피드핵(누적 dt) 방지 + 시퀀스 중복 무시', () => {
  const { sim, p } = rangeSim();
  const x0 = { ...p.pos };
  for (let i = 1; i <= 60; i++) sim.queueInput(p, sanitizeCmd({ seq: i, dt: 0.1, f: 1, yaw: p.yaw }));
  sim.step(1 / 30);
  const d1 = Math.hypot(p.pos.x - x0.x, p.pos.z - x0.z);
  assert.ok(d1 < 1.5, `한 틱에 6초 분량 이동 불가 (${d1.toFixed(2)}m)`);
  const x1 = { ...p.pos };
  sim.queueInput(p, sanitizeCmd({ seq: 3, dt: 0.03, f: 1, yaw: p.yaw }));
  sim.step(1 / 30);
  assert.ok(Math.hypot(p.pos.x - x1.x, p.pos.z - x1.z) < 1e-9, '이미 처리한 seq는 무시');
});

test('스냅샷: 팀별 숨김 정보 + 이벤트 필터', () => {
  const sim = new Sim({ mode: 'match', matchMode: 'quick', humans: [{ key: 'a', name: 'a', team: 0, agentId: 'radar' }] });
  sim.start();
  sim.advance(0.5);
  const a = sim.humanByKey.get('a');
  const s0 = encodeTeamState(sim, 0);
  const s1 = encodeTeamState(sim, 1);
  const enemyOfA = s0.a.find((x) => x.tm === 1);
  assert.ok(!('cr' in enemyOfA));
  assert.ok('cr' in s1.a.find((x) => x.tm === 1));
  const carrier = sim.actors.find((x) => x.hasCore);
  if (carrier) {
    const view = (carrier.team === 0 ? s1 : s0).a.find((x) => x.i === carrier.id);
    assert.equal(view.f & 16, 0, '상대 팀에게는 코어 소지자 비공개');
  }
  const me = encodeMe(sim, a);
  assert.equal(me.id, a.id);
  assert.ok(me.ws.secondary && me.ws.melee);
  const ev = [{ k: 'toast', text: 'x', to: a.id }, { k: 'toast', text: 'y', to: 999 }, { k: 'msg', team: 1 }, { k: 'msg', team: 0 }, { k: 'snd' }];
  assert.equal(filterEvents(ev, a).length, 3);
  assert.ok(JSON.stringify({ ...s0, me, ev }).length < 12000, '스냅샷 크기가 적당해야 함');
});
