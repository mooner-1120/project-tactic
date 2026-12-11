export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const DEG = Math.PI / 180;

export function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

export function wrapAngle(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** yaw 0 = -z 방향, yaw 양수 = 왼쪽 회전 (three.js 카메라 규약) */
export function dirFromYawPitch(yaw, pitch, out = { x: 0, y: 0, z: 0 }) {
  const cp = Math.cos(pitch);
  out.x = -Math.sin(yaw) * cp;
  out.y = Math.sin(pitch);
  out.z = -Math.cos(yaw) * cp;
  return out;
}

export function yawPitchTo(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const h = Math.hypot(dx, dz);
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, h) };
}

export function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
export function dist2(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function normalize(v) {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  v.x /= l; v.y /= l; v.z /= l;
  return v;
}

/** 방향 d 주위로 반경 angle(rad) 원뿔 안에서 균일 랜덤 방향 */
export function spreadDir(d, angle, rnd = Math.random) {
  if (angle <= 0) return { x: d.x, y: d.y, z: d.z };
  // d에 수직인 기저 생성
  let ux, uy, uz;
  if (Math.abs(d.y) < 0.99) { ux = -d.z; uy = 0; uz = d.x; } else { ux = 1; uy = 0; uz = 0; }
  const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
  const vx = d.y * uz - d.z * uy, vy = d.z * ux - d.x * uz, vz = d.x * uy - d.y * ux;
  const r = angle * Math.sqrt(rnd());
  const th = rnd() * Math.PI * 2;
  const a = Math.tan(r) * Math.cos(th), b = Math.tan(r) * Math.sin(th);
  return normalize({ x: d.x + ux * a + vx * b, y: d.y + uy * a + vy * b, z: d.z + uz * a + vz * b });
}

const AX = ['x', 'y', 'z'];
/** 레이-AABB (slab). 진입 t, 진출 t1, 진입면 법선 축/부호 반환 */
export function rayAABB(o, d, mn, mx, tmax = Infinity) {
  let t0 = -Infinity, t1 = Infinity, axis = 'y', sign = 1;
  for (let i = 0; i < 3; i++) {
    const a = AX[i];
    const od = o[a], dd = d[a];
    if (Math.abs(dd) < 1e-9) {
      if (od < mn[a] || od > mx[a]) return null;
      continue;
    }
    let ta = (mn[a] - od) / dd, tb = (mx[a] - od) / dd, s = -1;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
    if (ta > t0) { t0 = ta; axis = a; sign = s; }
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }
  if (t1 < 0 || t0 > tmax) return null;
  return { t: t0, t1, axis, sign };
}

/** 정규화된 방향 d, 길이 len 선분이 구와 교차하는지 */
export function segSphere(o, d, len, c, r) {
  const ox = c.x - o.x, oy = c.y - o.y, oz = c.z - o.z;
  const t = clamp(ox * d.x + oy * d.y + oz * d.z, 0, len);
  const px = o.x + d.x * t - c.x, py = o.y + d.y * t - c.y, pz = o.z + d.z * t - c.z;
  return px * px + py * py + pz * pz < r * r;
}

/** xz 평면에서 점과 선분 사이 거리 */
export function pointSegDist2D(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz || 1e-9;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1);
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

export function inRect(p, r, pad = 0) {
  return p.x >= r.min.x - pad && p.x <= r.max.x + pad && p.z >= r.min.z - pad && p.z <= r.max.z + pad;
}
