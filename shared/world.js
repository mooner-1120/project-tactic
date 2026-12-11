// 월드 충돌 / 레이캐스트 / 시야 판정. three.js 의존성 없음 (서버 재사용 가능).
import { rayAABB, segSphere } from './math.js';

// pen: 1m 두께당 관통 비용 (무기 pen 값과 비교)
export const MATERIALS = {
  concrete: { pen: 1.6 },
  metal: { pen: 1.0 },
  wood: { pen: 0.5 },
  shield: { pen: 99 },
};

export class World {
  constructor(map) {
    this.map = map;
    this.boxes = map.boxes.map((b, i) => ({ ...b, min: { ...b.min }, max: { ...b.max }, id: 's' + i }));
    this.dynamic = []; // 방벽 등 동적 박스 { min, max, mat, alive, hp, team }
    this.smokes = []; // { pos, r, scale, until }
  }

  forEachSolid(cb) {
    for (const b of this.boxes) if (cb(b) === true) return;
    for (const b of this.dynamic) if (b.alive && cb(b) === true) return;
  }

  /** 가장 가까운 충돌 (지면 포함) */
  raycast(o, d, tmax = 300, ground = true) {
    let best = null;
    const test = (b) => {
      const h = rayAABB(o, d, b.min, b.max, tmax);
      if (h && h.t >= 0 && (!best || h.t < best.t)) best = { t: h.t, t1: h.t1, box: b, axis: h.axis, sign: h.sign };
    };
    for (const b of this.boxes) test(b);
    for (const b of this.dynamic) if (b.alive) test(b);
    if (ground && d.y < -1e-6) {
      const t = -o.y / d.y;
      if (t >= 0 && t <= tmax && (!best || t < best.t)) best = { t, t1: t, box: null, ground: true, axis: 'y', sign: 1 };
    }
    return best;
  }

  /** 레이 위의 모든 박스 충돌 (관통 계산용), t 오름차순 */
  raycastAll(o, d, tmax = 300) {
    const hits = [];
    const test = (b) => {
      const h = rayAABB(o, d, b.min, b.max, tmax);
      if (h && h.t1 >= 0) hits.push({ t: Math.max(0, h.t), t1: h.t1, box: b, axis: h.axis, sign: h.sign });
    };
    for (const b of this.boxes) test(b);
    for (const b of this.dynamic) if (b.alive) test(b);
    if (d.y < -1e-6) {
      const t = -o.y / d.y;
      if (t >= 0 && t <= tmax) hits.push({ t, t1: t, box: null, ground: true, axis: 'y', sign: 1 });
    }
    hits.sort((a, b) => a.t - b.t);
    return hits;
  }

  /** a→b 사이에 벽/연막이 없는지 */
  segmentClear(a, b, smoke = true) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return true;
    const d = { x: dx / len, y: dy / len, z: dz / len };
    let blocked = false;
    this.forEachSolid((bx) => {
      const h = rayAABB(a, d, bx.min, bx.max, len);
      if (h && h.t1 >= 0 && h.t <= len) { blocked = true; return true; }
    });
    if (blocked) return false;
    if (smoke) for (const s of this.smokes) if (segSphere(a, d, len, s.pos, s.r * s.scale)) return false;
    return true;
  }

  smokeBlocks(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz) || 1e-6;
    const d = { x: dx / len, y: dy / len, z: dz / len };
    for (const s of this.smokes) if (segSphere(a, d, len, s.pos, s.r * s.scale)) return true;
    return false;
  }

  /** AABB 겹침 박스 찾기 */
  overlapAny(minx, miny, minz, maxx, maxy, maxz) {
    let found = null;
    this.forEachSolid((b) => {
      if (minx < b.max.x && maxx > b.min.x && miny < b.max.y && maxy > b.min.y && minz < b.max.z && maxz > b.min.z) {
        found = b; return true;
      }
    });
    return found;
  }

  /** 지상 보행 기준(무릎~머리 높이)으로 원이 막혀 있는지 — 봇 내비게이션용 */
  blockedCircle(x, z, r, includeDynamic = false) {
    const test = (b) =>
      b.min.y < 1.4 && b.max.y > 0.05 &&
      x > b.min.x - r && x < b.max.x + r && z > b.min.z - r && z < b.max.z + r;
    for (const b of this.boxes) if (test(b)) return true;
    if (includeDynamic) for (const b of this.dynamic) if (b.alive && test(b)) return true;
    return false;
  }

  segmentWalkable(x1, z1, x2, z2, r = 0.45, includeDynamic = false) {
    const len = Math.hypot(x2 - x1, z2 - z1);
    const n = Math.max(1, Math.ceil(len / 0.4));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      if (this.blockedCircle(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t, r, includeDynamic)) return false;
    }
    return true;
  }
}
