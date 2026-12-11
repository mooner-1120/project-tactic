// 무기 데이터 (기획서 7.2). 이름은 전부 오리지널/일반 명칭.
// spread: 라디안(원뿔 반경), recoil: [수직 반동(도), 수평 흔들림(도), 초반 상승 탄수]
import { seeded } from './math.js';

/** 무기마다 고정된 스프레이 패턴 + 약간의 랜덤 (외워서 제어 가능) */
function makePattern(seed, n, vert, horiz, rise) {
  const r = seeded(seed);
  const p = [];
  for (let i = 0; i < n; i++) {
    let dp, dy;
    if (i < rise) {
      dp = vert * (1 - i / (rise * 2.2));
      dy = (r() - 0.5) * horiz * 0.3;
    } else {
      dp = vert * 0.18;
      dy = horiz * Math.sin(i * 0.55 + seed) * 0.9 + (r() - 0.5) * horiz * 0.2;
    }
    p.push([dy, dp]);
  }
  return p;
}

const defs = [
  {
    id: 'knife', name: '전술 나이프', category: 'melee', slot: 'melee', price: 0, melee: true,
    dmg: { head: 50, body: 50, leg: 50 }, rate: 2.2, range: 2.4, mag: 1, reserve: 0, reload: 0,
    auto: true, spread: 0, moveSpread: 0, airSpread: 0, bloom: 0, maxBloom: 0, recoil: [0, 0, 1],
    pen: 0, speedMult: 1.1, vm: { kind: 'knife' },
  },
  {
    id: 'pistol', name: '기본 권총', category: 'sidearm', slot: 'secondary', price: 0,
    dmg: { head: 78, body: 26, leg: 22 }, falloff: [[30, 0.85]], rate: 6.5, mag: 12, reserve: 36, reload: 1.75,
    auto: false, spread: 0.004, moveSpread: 0.035, airSpread: 0.15, bloom: 0.004, maxBloom: 0.03,
    recoil: [0.9, 0.3, 3], pen: 0.4, seed: 11, vm: { kind: 'pistol', len: 0.22 },
  },
  {
    id: 'autoPistol', name: '자동 권총', category: 'sidearm', slot: 'secondary', price: 400,
    dmg: { head: 60, body: 22, leg: 18 }, falloff: [[20, 0.85]], rate: 10, mag: 15, reserve: 45, reload: 1.6,
    auto: true, spread: 0.012, moveSpread: 0.025, airSpread: 0.15, bloom: 0.004, maxBloom: 0.035,
    recoil: [0.55, 0.6, 4], pen: 0.4, seed: 23, vm: { kind: 'pistol', len: 0.26 },
  },
  {
    id: 'handCannon', name: '핸드캐논', category: 'sidearm', slot: 'secondary', price: 800,
    dmg: { head: 159, body: 55, leg: 47 }, falloff: [[30, 0.9]], rate: 2.2, mag: 6, reserve: 24, reload: 2.2,
    auto: false, spread: 0.005, moveSpread: 0.05, airSpread: 0.2, bloom: 0.02, maxBloom: 0.05,
    recoil: [3.0, 0.6, 1], pen: 0.9, seed: 31, vm: { kind: 'pistol', len: 0.32 },
  },
  {
    id: 'smgSmall', name: '소형 SMG', category: 'smg', slot: 'primary', price: 1000,
    dmg: { head: 67, body: 27, leg: 22 }, falloff: [[15, 0.8]], rate: 16, mag: 20, reserve: 60, reload: 1.6,
    auto: true, spread: 0.012, moveSpread: 0.012, airSpread: 0.12, bloom: 0.0025, maxBloom: 0.035,
    recoil: [0.35, 0.5, 6], pen: 0.4, seed: 41, vm: { kind: 'smg', len: 0.42 },
  },
  {
    id: 'smgTactical', name: '전술 SMG', category: 'smg', slot: 'primary', price: 1600,
    dmg: { head: 75, body: 30, leg: 25 }, falloff: [[20, 0.85]], rate: 13, mag: 30, reserve: 90, reload: 2.25,
    auto: true, spread: 0.009, moveSpread: 0.015, airSpread: 0.12, bloom: 0.0022, maxBloom: 0.03,
    recoil: [0.42, 0.55, 6], pen: 0.4, seed: 43, zoom: 1.15, vm: { kind: 'smg', len: 0.5 },
  },
  {
    id: 'shotgun', name: '펌프 샷건', category: 'shotgun', slot: 'primary', price: 900, pellets: 12,
    dmg: { head: 34, body: 17, leg: 14 }, falloff: [[8, 0.6], [14, 0.3]], rate: 1.1, mag: 5, reserve: 15, reload: 2.5,
    auto: false, spread: 0.065, moveSpread: 0.01, airSpread: 0.05, bloom: 0, maxBloom: 0,
    recoil: [4.0, 0, 1], pen: 0.3, seed: 51, vm: { kind: 'shotgun', len: 0.7 },
  },
  {
    id: 'carbine', name: '카빈', category: 'rifle', slot: 'primary', price: 2000,
    dmg: { head: 140, body: 39, leg: 33 }, falloff: [[30, 0.9]], rate: 9.5, mag: 25, reserve: 75, reload: 2.5,
    auto: true, spread: 0.004, moveSpread: 0.08, airSpread: 0.18, bloom: 0.0025, maxBloom: 0.03,
    recoil: [0.45, 0.55, 7], pen: 0.8, seed: 61, zoom: 1.2, vm: { kind: 'rifle', len: 0.62 },
  },
  {
    id: 'assault', name: '어설트 라이플', category: 'rifle', slot: 'primary', price: 2900,
    dmg: { head: 160, body: 40, leg: 34 }, rate: 9.75, mag: 25, reserve: 75, reload: 2.5,
    auto: true, spread: 0.003, moveSpread: 0.09, airSpread: 0.2, bloom: 0.003, maxBloom: 0.035,
    recoil: [0.62, 0.85, 8], pen: 0.8, seed: 67, zoom: 1.25, vm: { kind: 'rifle', len: 0.7 },
  },
  {
    id: 'marksman', name: '마크스맨 라이플', category: 'rifle', slot: 'primary', price: 2900,
    dmg: { head: 159, body: 45, leg: 38 }, falloff: [[50, 0.95]], rate: 4.5, mag: 20, reserve: 60, reload: 2.6,
    auto: false, spread: 0.0015, moveSpread: 0.1, airSpread: 0.2, bloom: 0.008, maxBloom: 0.03,
    recoil: [1.3, 0.2, 2], pen: 0.9, seed: 71, zoom: 1.6, vm: { kind: 'rifle', len: 0.78 },
  },
  {
    id: 'bolt', name: '볼트액션', category: 'sniper', slot: 'primary', price: 4500, sniper: true,
    dmg: { head: 255, body: 140, leg: 120 }, rate: 0.8, mag: 5, reserve: 15, reload: 3.0,
    auto: false, spread: 0.0015, unscopedSpread: 0.06, moveSpread: 0.2, airSpread: 0.3, bloom: 0, maxBloom: 0,
    recoil: [4.5, 0, 1], pen: 1.2, seed: 81, zoom: 2.5, speedMult: 0.92, vm: { kind: 'sniper', len: 0.9 },
  },
  {
    id: 'heavySniper', name: '헤비 스나이퍼', category: 'sniper', slot: 'primary', price: 5000, sniper: true,
    dmg: { head: 255, body: 150, leg: 127 }, rate: 0.6, mag: 4, reserve: 12, reload: 3.6,
    auto: false, spread: 0.001, unscopedSpread: 0.08, moveSpread: 0.25, airSpread: 0.3, bloom: 0, maxBloom: 0,
    recoil: [6, 0, 1], pen: 2.0, seed: 83, zoom: 3.0, speedMult: 0.88, vm: { kind: 'sniper', len: 1.0 },
  },
];

export const WEAPONS = {};
for (const d of defs) {
  d.pattern = makePattern(d.seed || 7, Math.max(2, d.mag + 2), d.recoil[0], d.recoil[1], d.recoil[2]);
  d.range ??= 200;
  d.speedMult ??= 1;
  WEAPONS[d.id] = d;
}

export const BUY_CATEGORIES = [
  { name: '보조무기', items: ['pistol', 'autoPistol', 'handCannon'] },
  { name: '기관단총 / 샷건', items: ['smgSmall', 'smgTactical', 'shotgun'] },
  { name: '소총', items: ['carbine', 'assault', 'marksman'] },
  { name: '저격', items: ['bolt', 'heavySniper'] },
];

/** 거리 감쇠 반영 데미지 */
export function damageAt(def, part, dist) {
  let dmg = def.dmg[part];
  if (def.falloff) for (const [d, m] of def.falloff) if (dist > d) dmg = def.dmg[part] * m;
  return dmg;
}
