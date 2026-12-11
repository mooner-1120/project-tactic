// 봇 내비게이션: 맵을 격자로 샘플링해 자동 생성한 그래프 + A*.

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

export class NavGrid {
  constructor(world, step = 2) {
    const b = world.map.bounds;
    this.world = world;
    this.step = step;
    this.minX = b.minX; this.minZ = b.minZ;
    this.nx = Math.floor((b.maxX - b.minX) / step);
    this.nz = Math.floor((b.maxZ - b.minZ) / step);
    const n = this.nx * this.nz;
    this.n = n;
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.walk = new Uint8Array(n);
    for (let iz = 0; iz < this.nz; iz++) {
      for (let ix = 0; ix < this.nx; ix++) {
        const i = iz * this.nx + ix;
        const x = this.minX + step * (ix + 0.5), z = this.minZ + step * (iz + 0.5);
        this.px[i] = x; this.pz[i] = z;
        this.walk[i] = world.blockedCircle(x, z, 0.5) ? 0 : 1;
      }
    }
    this.nbrs = new Array(n);
    for (let i = 0; i < n; i++) {
      const list = [];
      if (this.walk[i]) {
        const ix = i % this.nx, iz = (i / this.nx) | 0;
        for (const [dx, dz] of DIRS) {
          const jx = ix + dx, jz = iz + dz;
          if (jx < 0 || jz < 0 || jx >= this.nx || jz >= this.nz) continue;
          const j = jz * this.nx + jx;
          if (!this.walk[j]) continue;
          if (!world.segmentWalkable(this.px[i], this.pz[i], this.px[j], this.pz[j], 0.45)) continue;
          list.push(j, Math.hypot(dx, dz) * step);
        }
      }
      this.nbrs[i] = list;
    }
    this._rectCache = new Map();
  }

  nearest(x, z) {
    const cx = Math.floor((x - this.minX) / this.step), cz = Math.floor((z - this.minZ) / this.step);
    let best = -1, bestD = Infinity;
    for (let r = 0; r < 8; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const ix = cx + dx, iz = cz + dz;
          if (ix < 0 || iz < 0 || ix >= this.nx || iz >= this.nz) continue;
          const i = iz * this.nx + ix;
          if (!this.walk[i] || this.nbrs[i].length === 0) continue;
          const d = Math.hypot(this.px[i] - x, this.pz[i] - z);
          if (d < bestD) { bestD = d; best = i; }
        }
      }
      if (best >= 0) return best;
    }
    return best;
  }

  /** A* 경로. 반환: [{x,z}, ...] (마지막은 목표 지점) 또는 null */
  findPath(sx, sz, tx, tz) {
    const s = this.nearest(sx, sz), t = this.nearest(tx, tz);
    if (s < 0 || t < 0) return null;
    const n = this.n;
    const g = new Float32Array(n).fill(Infinity);
    const parent = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const heap = []; // [f, i]
    const push = (f, i) => {
      heap.push([f, i]);
      let k = heap.length - 1;
      while (k > 0) {
        const p = (k - 1) >> 1;
        if (heap[p][0] <= heap[k][0]) break;
        [heap[p], heap[k]] = [heap[k], heap[p]]; k = p;
      }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let k = 0;
        for (;;) {
          const l = 2 * k + 1, r = l + 1;
          let m = k;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === k) break;
          [heap[m], heap[k]] = [heap[k], heap[m]]; k = m;
        }
      }
      return top;
    };
    const h = (i) => Math.hypot(this.px[i] - this.px[t], this.pz[i] - this.pz[t]);
    g[s] = 0;
    push(h(s), s);
    while (heap.length) {
      const [, i] = pop();
      if (closed[i]) continue;
      if (i === t) break;
      closed[i] = 1;
      const nb = this.nbrs[i];
      for (let k = 0; k < nb.length; k += 2) {
        const j = nb[k];
        if (closed[j]) continue;
        const ng = g[i] + nb[k + 1];
        if (ng < g[j]) { g[j] = ng; parent[j] = i; push(ng + h(j), j); }
      }
    }
    if (s !== t && parent[t] < 0) return null;
    const out = [];
    for (let i = t; i >= 0; i = parent[i]) {
      out.push({ x: this.px[i], z: this.pz[i] });
      if (i === s) break;
    }
    out.reverse();
    const last = out[out.length - 1];
    if (!last || this.world.segmentWalkable(last.x, last.z, tx, tz, 0.35)) out.push({ x: tx, z: tz });
    return out;
  }

  /** 사각형 안의 랜덤 보행 가능 노드 */
  randomIn(rect, rnd = Math.random) {
    const key = `${rect.min.x},${rect.min.z},${rect.max.x},${rect.max.z}`;
    let list = this._rectCache.get(key);
    if (!list) {
      list = [];
      for (let i = 0; i < this.n; i++) {
        if (!this.walk[i] || this.nbrs[i].length === 0) continue;
        const x = this.px[i], z = this.pz[i];
        if (x >= rect.min.x && x <= rect.max.x && z >= rect.min.z && z <= rect.max.z) list.push(i);
      }
      this._rectCache.set(key, list);
    }
    if (!list.length) return { x: (rect.min.x + rect.max.x) / 2, z: (rect.min.z + rect.max.z) / 2 };
    const i = list[Math.floor(rnd() * list.length)];
    return { x: this.px[i], z: this.pz[i] };
  }

  randomNear(x, z, radius, rnd = Math.random) {
    for (let k = 0; k < 20; k++) {
      const a = rnd() * Math.PI * 2, r = radius * Math.sqrt(rnd());
      const i = this.nearest(x + Math.cos(a) * r, z + Math.sin(a) * r);
      if (i >= 0) return { x: this.px[i], z: this.pz[i] };
    }
    return { x, z };
  }
}
