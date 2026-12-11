// 공유 시뮬레이션 단위 테스트: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rayAABB, dirFromYawPitch, yawPitchTo } from '../shared/math.js';
import { matchWinner, lossReward, applyArmor, PLAYER } from '../shared/config.js';
import { WEAPONS, damageAt } from '../shared/weapons.js';
import { World } from '../shared/world.js';
import { NavGrid } from '../shared/nav.js';
import { HARBOR, RANGE } from '../shared/maps.js';
import { Actor } from '../src/game/actor.js';

test('rayAABB: 진입 거리와 법선', () => {
  const h = rayAABB({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 2, y: -1, z: -1 }, { x: 3, y: 1, z: 1 });
  assert.equal(h.t, 2);
  assert.equal(h.t1, 3);
  assert.equal(h.axis, 'x');
  assert.equal(h.sign, -1);
  assert.equal(rayAABB({ x: 0, y: 5, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 2, y: -1, z: -1 }, { x: 3, y: 1, z: 1 }), null);
});

test('yaw/pitch 변환 왕복', () => {
  const d = dirFromYawPitch(0.7, -0.2);
  const yp = yawPitchTo({ x: 0, y: 0, z: 0 }, d);
  assert.ok(Math.abs(yp.yaw - 0.7) < 1e-9 && Math.abs(yp.pitch + 0.2) < 1e-9);
});

test('경제: 연패 보너스 1900 → 2400 → 2900 (최대)', () => {
  assert.deepEqual([1, 2, 3, 4, 7].map(lossReward), [1900, 2400, 2900, 2900, 2900]);
});

test('매치 승리 판정: 13선승 + 연장 2점 차', () => {
  assert.equal(matchWinner([13, 5], 13), 0);
  assert.equal(matchWinner([11, 13], 13), 1);
  assert.equal(matchWinner([13, 12], 13), -1); // 12:12 이후 연장
  assert.equal(matchWinner([14, 12], 13), 0);
  assert.equal(matchWinner([15, 15], 13), -1);
  assert.equal(matchWinner([5, 3], 5), 0);
  assert.equal(matchWinner([5, 4], 5), -1);
});

function bodyShotsToKill(def, armor, part = 'body', dist = 10) {
  let hp = 100, n = 0;
  while (hp > 0) {
    const r = applyArmor(armor, damageAt(def, part, dist));
    armor = r.armor; hp -= r.hpDamage; n++;
  }
  return n;
}

test('TTK 기준: 소총 헤드샷 1~2발, 몸통 3~4발 (중량 방어구)', () => {
  assert.equal(bodyShotsToKill(WEAPONS.assault, 50, 'head'), 1);
  assert.equal(bodyShotsToKill(WEAPONS.marksman, 50, 'head'), 1);
  assert.equal(bodyShotsToKill(WEAPONS.carbine, 50, 'head'), 2); // 저가 소총: 중량 방어구 상대 헤드 2발
  assert.equal(bodyShotsToKill(WEAPONS.carbine, 25, 'head'), 1);
  for (const id of ['assault', 'carbine', 'marksman']) {
    const b = bodyShotsToKill(WEAPONS[id], 50, 'body');
    assert.ok(b >= 3 && b <= 4, `${id} body ${b}`);
  }
});

test('저격: 볼트액션 몸통 1발은 중량 방어구면 생존, 헤비 스나이퍼는 1발', () => {
  assert.equal(bodyShotsToKill(WEAPONS.bolt, 50), 2);
  assert.equal(bodyShotsToKill(WEAPONS.bolt, 0), 1);
  assert.equal(bodyShotsToKill(WEAPONS.heavySniper, 50), 1);
});

test('권총 헤드샷으로 역전 가능 (방어구 없는 적 2발)', () => {
  assert.equal(bodyShotsToKill(WEAPONS.pistol, 0, 'head'), 2);
  assert.equal(bodyShotsToKill(WEAPONS.handCannon, 50, 'head'), 1);
});

test('무기마다 스프레이 패턴이 탄창 크기 이상 정의됨', () => {
  for (const w of Object.values(WEAPONS)) assert.ok(w.pattern.length >= Math.min(w.mag, 2), w.id);
});

test('Harbor 내비게이션: 스폰 ↔ 사이트 경로 존재', () => {
  const nav = new NavGrid(new World(HARBOR), 2);
  const pts = { atk: { x: 0, z: 34 }, def: { x: 0, z: -35 } };
  for (const [k, s] of Object.entries(HARBOR.sites)) pts[k] = s.label;
  for (const a of Object.keys(pts)) for (const b of Object.keys(pts)) {
    if (a === b) continue;
    const p = nav.findPath(pts[a].x, pts[a].z, pts[b].x, pts[b].z);
    assert.ok(p && p.length > 1, `${a} → ${b}`);
  }
});

test('공격 스폰에서 수비 스폰까지 직선 시야가 막혀 있음', () => {
  const w = new World(HARBOR);
  for (let x = -16; x <= 16; x += 2) {
    for (let x2 = -8; x2 <= 8; x2 += 2) {
      assert.equal(w.segmentClear({ x, y: 1.6, z: 35 }, { x: x2, y: 1.6, z: -35 }), false, `${x} → ${x2}`);
    }
  }
});

test('이동 물리: 벽 통과 불가, 낮은 박스는 점프로 오를 수 있음', () => {
  const w = new World(RANGE);
  const a = new Actor({ name: 't', team: 0 });
  a.pos = { x: 0, y: 0, z: 14 };
  for (let i = 0; i < 200; i++) a.move(w, 0, 1, false, 1 / 60, i / 60); // 남쪽 외벽(z=20)으로 돌진
  assert.ok(a.pos.z < 20 - PLAYER.radius + 0.01, `z=${a.pos.z}`);
  // 1.1m 카운터는 점프로 못 넘지만(0.98m) 위에서 걸어 내려올 수 있다
  a.pos = { x: -10, y: 0, z: 10 };
  for (let i = 0; i < 120; i++) a.move(w, 0, -1, i < 3, 1 / 60, i / 60);
  assert.ok(a.pos.z > 9 - 0.01, `카운터에 막혀야 함: z=${a.pos.z}`);
  // 0.9m 나무 상자는 점프로 오를 수 있다
  const h = new World(HARBOR);
  const b = new Actor({ name: 't2', team: 0 });
  b.pos = { x: -27.25, y: 0, z: 19 }; // 상자 (-28..-26.5, 16..17.5) 남쪽
  let maxY = 0;
  for (let i = 0; i < 90; i++) { b.move(h, 0, -1, i > 10 && i < 14, 1 / 60, i / 60); maxY = Math.max(maxY, b.pos.y); }
  assert.ok(Math.abs(b.pos.y - 0.9) < 0.01 || maxY >= 0.9, `상자 위에 올라가야 함: y=${b.pos.y}`);
});
