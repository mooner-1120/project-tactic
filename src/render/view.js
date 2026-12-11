// three.js 렌더링: 그레이박스 맵, 캐릭터, 뷰모델, 이펙트 (기획서 12장: 스타일라이즈드, 가독성 우선)
import * as THREE from 'three';
import { AGENTS } from '../../shared/agents.js';

const MAT_COLORS = {
  concrete: [0xc9c2b4, 0xbdb6a8, 0xd2cbbd],
  metal: [0x2f7f7a, 0xc98a2b, 0x5c6f86, 0x8a5a3c, 0x6b7f3a],
  wood: [0xb08650, 0xa57b4d],
};
export const TEAM_COLORS = { ally: 0x3d8bff, enemy: 0xe8463c, enemyCB: 0xffc400 };

function textSprite(text, { size = 64, color = '#fff', bg = null, font = 'bold', scale = 1 } = {}) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = `${font} ${size}px sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + 24;
  c.width = w; c.height = size + 24;
  ctx.font = `${font} ${size}px sans-serif`;
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, c.width, c.height); }
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = size / 10;
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.strokeText(text, c.width / 2, c.height / 2);
  ctx.fillText(text, c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true });
  const s = new THREE.Sprite(mat);
  s.scale.set((c.width / c.height) * scale, scale, 1);
  s.renderOrder = 999;
  return s;
}

function gridTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#7d7a72';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 400; i++) {
    ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.05})`;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 3, 3);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.13)';
  ctx.lineWidth = 3;
  ctx.strokeRect(0, 0, 256, 256);
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(128, 0); ctx.lineTo(128, 256); ctx.moveTo(0, 128); ctx.lineTo(256, 128); ctx.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export class View {
  constructor(container, settings) {
    this.settings = settings;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.autoClear = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);
    this.canvas = this.renderer.domElement;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9cc3dd);
    this.scene.fog = new THREE.Fog(0x9cc3dd, 70, 180);
    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 500);
    this.camera.rotation.order = 'YXZ';

    const hemi = new THREE.HemisphereLight(0xe8f2ff, 0x6b604f, 1.7);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff3e0, 2.4);
    sun.position.set(35, 70, 25);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = -55; sc.right = 55; sc.top = 55; sc.bottom = -55; sc.near = 10; sc.far = 180;
    sun.shadow.bias = -0.0005;
    this.scene.add(sun);

    // 뷰모델 (별도 씬, 벽 뚫림 방지)
    this.vmScene = new THREE.Scene();
    this.vmCamera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 10);
    this.vmScene.add(new THREE.HemisphereLight(0xffffff, 0x555555, 2.2));
    const vmSun = new THREE.DirectionalLight(0xffffff, 1.6);
    vmSun.position.set(1, 2, 1);
    this.vmScene.add(vmSun);
    this.vm = null;
    this.vmDefId = null;
    this.vmState = { kick: 0, bob: 0, switchT: 1, flash: 0 };

    this.actorMeshes = new Map();
    this.entityMeshes = new Map();
    this.smokeMeshes = new Map();
    this.boxMeshes = new Map();
    this.fx = [];

    this._initPools();
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    this.renderer.dispose();
    this.canvas.remove();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.vmCamera.aspect = w / h;
    this.vmCamera.updateProjectionMatrix();
  }

  // ---------------- 월드 ----------------
  buildWorld(world) {
    const map = world.map;
    const b = map.bounds;
    const gw = b.maxX - b.minX + 20, gd = b.maxZ - b.minZ + 20;
    const tex = gridTexture();
    tex.repeat.set(gw / 4, gd / 4);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(gw, gd), new THREE.MeshLambertMaterial({ map: tex }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
    ground.receiveShadow = true;
    this.scene.add(ground);

    let i = 0;
    for (const box of world.boxes) {
      const sx = box.max.x - box.min.x, sy = box.max.y - box.min.y, sz = box.max.z - box.min.z;
      const palette = MAT_COLORS[box.mat] || MAT_COLORS.concrete;
      const color = palette[(i++ * 7 + Math.floor(sx * 3 + sz)) % palette.length];
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), new THREE.MeshLambertMaterial({ color }));
      mesh.position.set((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25 }));
      mesh.add(edges);
      // 컨테이너 골판 느낌 줄무늬
      if (box.mat === 'metal' && sy > 2 && sy < 3) {
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.02, 0.12, sz + 0.02), new THREE.MeshLambertMaterial({ color: 0x222222 }));
        stripe.position.y = sy / 2 - 0.15;
        mesh.add(stripe);
      }
    }

    // 사이트 표시
    for (const [k, s] of Object.entries(map.sites || {})) {
      const w = s.max.x - s.min.x, d = s.max.z - s.min.z;
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.12, depthWrite: false }));
      plane.rotation.x = -Math.PI / 2;
      plane.position.set((s.min.x + s.max.x) / 2, 0.02, (s.min.z + s.max.z) / 2);
      this.scene.add(plane);
      const border = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, d)), new THREE.LineBasicMaterial({ color: 0xffd166 }));
      border.rotation.x = -Math.PI / 2;
      border.position.copy(plane.position).setY(0.03);
      this.scene.add(border);
      const label = textSprite(k, { size: 96, color: '#ffd166', scale: 2.2 });
      label.material.depthTest = true;
      label.position.set(s.label.x, 5.5, s.label.z);
      this.scene.add(label);
    }

    // 코어
    const core = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.45, 8), new THREE.MeshLambertMaterial({ color: 0x333333 }));
    body.position.y = 0.22;
    const glow = new THREE.Mesh(new THREE.OctahedronGeometry(0.16), new THREE.MeshBasicMaterial({ color: 0xff3355 }));
    glow.position.y = 0.6;
    core.add(body, glow);
    core.userData.glow = glow;
    core.visible = false;
    this.coreMesh = core;
    this.scene.add(core);
  }

  // ---------------- 캐릭터 ----------------
  teamColor(actor, viewerTeam) {
    if (actor.team === viewerTeam) return TEAM_COLORS.ally;
    return this.settings.colorblind ? TEAM_COLORS.enemyCB : TEAM_COLORS.enemy;
  }

  _makeActorMesh(actor, viewerTeam) {
    const g = new THREE.Group();
    const color = this.teamColor(actor, viewerTeam);
    const ally = actor.team === viewerTeam;
    const mat = new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: ally ? 0.1 : 0.25 });
    const dark = new THREE.MeshLambertMaterial({ color: new THREE.Color(color).multiplyScalar(0.5) });
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.44, 1, 0.3), dark);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1, 0.36), mat);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), mat);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.08, 0.04), new THREE.MeshBasicMaterial({ color: 0x111111 }));
    visor.position.set(0, 0.03, -0.16);
    head.add(visor);
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.08, 0.38), new THREE.MeshBasicMaterial({ color: AGENTS[actor.agentId]?.color || '#fff' }));
    const gun = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.6), new THREE.MeshLambertMaterial({ color: 0x222428 }));
    for (const m of [legs, body, head, gun]) { m.castShadow = true; g.add(m); }
    g.add(band);
    if (actor.isTarget) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.03, 6, 16), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      ring.position.set(0, 0, -0.19);
      body.add(ring);
    }
    const marker = textSprite('◆', { size: 64, color: this.settings.colorblind ? '#ffc400' : '#ff4040', scale: 0.5 });
    marker.visible = false;
    g.add(marker);
    let tag = null;
    if (ally && !actor.isPlayer) {
      tag = textSprite(actor.name, { size: 40, color: '#9cc8ff', scale: 0.32 });
      g.add(tag);
    }
    g.userData = { legs, body, head, gun, band, marker, tag };
    this.scene.add(g);
    return g;
  }

  updateActors(actors, now, viewActor, viewerTeam) {
    for (const a of actors) {
      let g = this.actorMeshes.get(a);
      if (!g) { g = this._makeActorMesh(a, viewerTeam); this.actorMeshes.set(a, g); }
      const u = g.userData;
      const firstPerson = a === viewActor && a.alive;
      g.visible = !firstPerson && (a.alive || now - a.deathTime < 4);
      if (!g.visible) continue;
      g.position.set(a.pos.x, a.pos.y, a.pos.z);
      const h = a.height, legTop = h * 0.45, headBot = h - 0.32;
      u.legs.scale.y = legTop; u.legs.position.y = legTop / 2;
      u.body.scale.y = headBot - legTop; u.body.position.y = (legTop + headBot) / 2;
      u.band.position.y = headBot - 0.12;
      u.head.position.y = h - 0.16;
      u.gun.position.set(0.24, headBot - 0.2, -0.28);
      u.gun.rotation.x = a.pitch;
      if (a.alive) g.rotation.set(0, a.yaw, 0, 'YXZ');
      else {
        const t = Math.min(1, (now - a.deathTime) / 0.35);
        g.rotation.set((-Math.PI / 2) * t, a.yaw, 0, 'YXZ');
      }
      const enemy = a.team !== viewerTeam;
      u.marker.visible = enemy && a.alive && now < a.revealedUntil;
      u.marker.position.y = h + 0.45;
      if (u.tag) { u.tag.visible = a.alive; u.tag.position.y = h + 0.35; }
    }
  }

  // ---------------- 스킬/설치물 ----------------
  syncEntities(entities, smokes, now) {
    const seen = new Set();
    for (const e of entities) {
      seen.add(e);
      let m = this.entityMeshes.get(e);
      if (!m) { m = this._makeEntityMesh(e); this.entityMeshes.set(e, m); this.scene.add(m); }
      this._updateEntityMesh(e, m, now);
    }
    for (const [e, m] of this.entityMeshes) if (!seen.has(e)) { this.scene.remove(m); this.entityMeshes.delete(e); }

    const seenS = new Set();
    for (const s of smokes) {
      seenS.add(s);
      let m = this.smokeMeshes.get(s);
      if (!m) {
        const color = s.kind === 'wall' ? 0x8f86b8 : s.kind === 'cloud' ? 0xa7a3b8 : 0x9a96aa;
        m = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), new THREE.MeshLambertMaterial({ color, transparent: true, opacity: 0.96, side: THREE.DoubleSide, depthWrite: false }));
        m.renderOrder = 5;
        this.smokeMeshes.set(s, m);
        this.scene.add(m);
      }
      m.position.set(s.pos.x, s.pos.y, s.pos.z);
      m.scale.setScalar(Math.max(0.01, s.r * s.scale));
    }
    for (const [s, m] of this.smokeMeshes) if (!seenS.has(s)) { this.scene.remove(m); this.smokeMeshes.delete(s); }
  }

  _makeEntityMesh(e) {
    const g = new THREE.Group();
    switch (e.type) {
      case 'flashProj':
        g.add(new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshBasicMaterial({ color: 0xfff6c0 })));
        break;
      case 'drone': {
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.12, 0.4), new THREE.MeshLambertMaterial({ color: 0x1d8f80 }));
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), new THREE.MeshBasicMaterial({ color: 0x2ee6c8 }));
        eye.position.y = -0.08;
        g.add(m, eye);
        break;
      }
      case 'turret': {
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.3, 0.5, 8), new THREE.MeshLambertMaterial({ color: 0x3d4a3a }));
        base.position.y = -0.2;
        const head = new THREE.Group();
        const hb = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.22, 0.4), new THREE.MeshLambertMaterial({ color: 0x7ed957 }));
        const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.4), new THREE.MeshLambertMaterial({ color: 0x222222 }));
        barrel.position.z = -0.35;
        head.add(hb, barrel);
        head.position.y = 0.2;
        g.add(base, head);
        g.userData.head = head;
        break;
      }
      case 'tripwire': {
        const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(e.a.x, e.a.y, e.a.z), new THREE.Vector3(e.b.x, e.b.y, e.b.z)]);
        g.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: e.team === 0 ? 0x7ed957 : 0xff6060 })));
        break;
      }
      case 'barrier': {
        const b = e.box;
        const m = new THREE.Mesh(new THREE.BoxGeometry(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z), new THREE.MeshLambertMaterial({ color: 0x5fd3ff, transparent: true, opacity: 0.55, emissive: 0x2288aa, emissiveIntensity: 0.5 }));
        m.position.set((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2);
        g.add(m);
        g.userData.mesh = m;
        break;
      }
      case 'zone': {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(e.r, e.r, 3, 32, 1, true), new THREE.MeshBasicMaterial({ color: 0x7ed957, transparent: true, opacity: 0.15, side: THREE.DoubleSide, depthWrite: false }));
        m.position.set(e.pos.x, e.pos.y + 1.5, e.pos.z);
        g.add(m);
        break;
      }
    }
    return g;
  }

  _updateEntityMesh(e, g, now) {
    if (e.type === 'flashProj' || e.type === 'drone') g.position.set(e.pos.x, e.pos.y, e.pos.z);
    if (e.type === 'drone') g.rotation.y = now * 3;
    if (e.type === 'turret') {
      g.position.set(e.pos.x, e.pos.y, e.pos.z);
      g.userData.head.rotation.y = e.aimYaw;
    }
    if (e.type === 'barrier') g.userData.mesh.material.opacity = 0.25 + 0.35 * (e.box.hp / e.box.maxHp);
  }

  updateCore(core, now) {
    const m = this.coreMesh;
    if (!m) return;
    const p = core && (core.planted && !core.exploded ? core.plantPos : core.dropPos);
    m.visible = !!p;
    if (!p) return;
    m.position.set(p.x, p.y, p.z);
    const blink = core.planted ? (Math.sin(now * (6 + (now - core.plantedAt) * 0.5)) > 0) : true;
    m.userData.glow.material.color.setHex(blink ? 0xff3355 : 0x441018);
    m.userData.glow.rotation.y = now * 2;
  }

  // ---------------- 이펙트 ----------------
  _initPools() {
    this.tracers = [];
    for (let i = 0; i < 48; i++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0 }));
      line.frustumCulled = false;
      line.visible = false;
      this.scene.add(line);
      this.tracers.push({ line, until: 0, dur: 0.06 });
    }
    this.tracerIdx = 0;

    this.decals = [];
    const decalGeo = new THREE.PlaneGeometry(0.09, 0.09);
    const decalMat = new THREE.MeshBasicMaterial({ color: 0x1a1a1a, transparent: true, opacity: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    for (let i = 0; i < 100; i++) {
      const m = new THREE.Mesh(decalGeo, decalMat);
      m.visible = false;
      this.scene.add(m);
      this.decals.push(m);
    }
    this.decalIdx = 0;

    this.puffs = [];
    for (let i = 0; i < 40; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
      s.visible = false;
      this.scene.add(s);
      this.puffs.push({ s, t0: 0, dur: 0.2, size: 0.3 });
    }
    this.puffIdx = 0;
  }

  tracer(from, to, color = 0xffe08a, dur = 0.06) {
    const t = this.tracers[this.tracerIdx++ % this.tracers.length];
    const arr = t.line.geometry.attributes.position.array;
    arr[0] = from.x; arr[1] = from.y; arr[2] = from.z;
    arr[3] = to.x; arr[4] = to.y; arr[5] = to.z;
    t.line.geometry.attributes.position.needsUpdate = true;
    t.line.material.color.setHex(color);
    t.line.material.opacity = 0.9;
    t.line.visible = true;
    t.until = performance.now() / 1000 + dur;
    t.dur = dur;
  }

  impact(p, axis, sign) {
    const m = this.decals[this.decalIdx++ % this.decals.length];
    const n = new THREE.Vector3(axis === 'x' ? sign : 0, axis === 'y' ? sign : 0, axis === 'z' ? sign : 0);
    m.position.set(p.x + n.x * 0.01, p.y + n.y * 0.01, p.z + n.z * 0.01);
    m.lookAt(m.position.clone().add(n));
    m.visible = true;
    this.puff(p, 0xd8cfc0, 0.25, 0.25);
  }

  puff(p, color = 0xffffff, size = 0.3, dur = 0.2) {
    const P = this.puffs[this.puffIdx++ % this.puffs.length];
    P.s.position.set(p.x, p.y, p.z);
    P.s.material.color.setHex(color);
    P.s.material.opacity = 0.9;
    P.s.scale.setScalar(size);
    P.s.visible = true;
    P.t0 = performance.now() / 1000;
    P.dur = dur;
    P.size = size;
  }

  ring(p, radius, color, dur) {
    const m = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 48), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(p.x, (p.y || 0) + 0.1, p.z);
    this.scene.add(m);
    this.fx.push({ mesh: m, t0: performance.now() / 1000, dur, update: (k) => { m.scale.setScalar(Math.max(0.01, radius * k)); m.material.opacity = 0.7 * (1 - k); } });
  }

  flashBurst(p) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1, depthWrite: false }));
    m.position.set(p.x, p.y, p.z);
    this.scene.add(m);
    this.fx.push({ mesh: m, t0: performance.now() / 1000, dur: 0.25, update: (k) => { m.scale.setScalar(0.3 + k * 1.5); m.material.opacity = 1 - k; } });
  }

  explosion(p, radius) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.9, depthWrite: false }));
    m.position.set(p.x, p.y + 1, p.z);
    this.scene.add(m);
    this.fx.push({ mesh: m, t0: performance.now() / 1000, dur: 1.2, update: (k) => { m.scale.setScalar(radius * Math.sqrt(k) + 0.1); m.material.opacity = 0.9 * (1 - k); } });
  }

  _updateFx() {
    const t = performance.now() / 1000;
    for (const tr of this.tracers) {
      if (!tr.line.visible) continue;
      const left = tr.until - t;
      if (left <= 0) tr.line.visible = false;
      else tr.line.material.opacity = 0.9 * (left / tr.dur);
    }
    for (const P of this.puffs) {
      if (!P.s.visible) continue;
      const k = (t - P.t0) / P.dur;
      if (k >= 1) P.s.visible = false;
      else { P.s.material.opacity = 0.9 * (1 - k); P.s.scale.setScalar(P.size * (1 + k)); }
    }
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      const k = (t - f.t0) / f.dur;
      if (k >= 1) { this.scene.remove(f.mesh); f.mesh.geometry.dispose(); f.mesh.material.dispose(); this.fx.splice(i, 1); }
      else f.update(k);
    }
  }

  // ---------------- 뷰모델 ----------------
  _buildViewmodel(def) {
    const g = new THREE.Group();
    const dark = new THREE.MeshLambertMaterial({ color: 0x2b2e33 });
    const mid = new THREE.MeshLambertMaterial({ color: 0x4a4f57 });
    const accent = new THREE.MeshLambertMaterial({ color: 0x3d8bff });
    const skin = new THREE.MeshLambertMaterial({ color: 0x2a2f3a });
    const vm = def.vm || {};
    const len = vm.len || 0.5;
    const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
    if (vm.kind === 'knife') {
      add(new THREE.BoxGeometry(0.02, 0.05, 0.28), new THREE.MeshLambertMaterial({ color: 0xc8ccd2 }), 0, 0.02, -0.2);
      add(new THREE.BoxGeometry(0.035, 0.05, 0.12), dark, 0, 0, -0.02);
    } else {
      add(new THREE.BoxGeometry(0.07, 0.1, len), dark, 0, 0, -len / 2);
      add(new THREE.BoxGeometry(0.035, 0.035, 0.12), mid, 0, 0.02, -len - 0.05);
      add(new THREE.BoxGeometry(0.06, 0.14, 0.07), mid, 0, -0.1, -0.05);
      if (vm.kind !== 'pistol') {
        add(new THREE.BoxGeometry(0.05, 0.14, 0.08), mid, 0, -0.11, -len * 0.45);
        add(new THREE.BoxGeometry(0.06, 0.09, 0.2), dark, 0, -0.02, 0.1);
        add(new THREE.BoxGeometry(0.072, 0.02, len * 0.6), accent, 0, 0.055, -len * 0.4);
      }
      if (vm.kind === 'sniper') {
        const sc = add(new THREE.CylinderGeometry(0.03, 0.03, 0.28, 10), mid, 0, 0.09, -len * 0.4);
        sc.rotation.x = Math.PI / 2;
      }
      if (vm.kind === 'shotgun') add(new THREE.BoxGeometry(0.08, 0.06, 0.18), mid, 0, -0.07, -len * 0.6);
    }
    add(new THREE.BoxGeometry(0.06, 0.06, 0.22), skin, -0.02, -0.1, 0.06);
    const flash = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide }));
    flash.position.set(0, 0.02, -len - 0.14);
    flash.visible = false;
    g.add(flash);
    g.userData.flash = flash;
    g.scale.setScalar(0.42);
    return g;
  }

  kick(def) {
    this.vmState.kick = Math.min(1, this.vmState.kick + (def.category === 'sniper' || def.category === 'shotgun' ? 1 : 0.45));
    this.vmState.flash = 0.05;
  }

  updateViewmodel(actor, dt, now) {
    if (!actor || !actor.alive) { if (this.vm) this.vm.visible = false; return; }
    const w = actor.weapon();
    const def = w.def;
    if (this.vmDefId !== def.id) {
      if (this.vm) this.vmScene.remove(this.vm);
      this.vm = this._buildViewmodel(def);
      this.vmScene.add(this.vm);
      this.vmDefId = def.id;
      this.vmState.switchT = 0;
    }
    const s = this.vmState;
    s.switchT = Math.min(1, s.switchT + dt / 0.4);
    s.kick = Math.max(0, s.kick - dt * 6);
    s.flash -= dt;
    const speed = Math.hypot(actor.vel.x, actor.vel.z);
    if (actor.onGround) s.bob += dt * speed * 1.7;
    const bobAmt = Math.min(1, speed / 5.4) * 0.012;
    const side = this.settings.leftHand ? -1 : 1;
    let y = -0.15 + Math.abs(Math.sin(s.bob)) * bobAmt - (1 - s.switchT) * 0.2;
    let rx = s.kick * 0.25;
    if (w.reloading) {
      const k = (now - w.reloadStart) / Math.max(0.01, w.reloadEnd - w.reloadStart);
      rx -= Math.sin(Math.PI * Math.min(1, k)) * 0.7;
      y -= Math.sin(Math.PI * Math.min(1, k)) * 0.05;
    }
    if (def.melee && now - w.lastShot < 0.25) rx -= Math.sin(((now - w.lastShot) / 0.25) * Math.PI) * 0.9;
    this.vm.position.set(side * (0.17 + Math.sin(s.bob * 0.5) * bobAmt), y, -0.42 + s.kick * 0.04);
    this.vm.rotation.set(rx, side * 0.04, 0);
    this.vm.visible = !(actor.scoped && def.sniper);
    this.vm.userData.flash.visible = s.flash > 0;
    if (s.flash > 0) this.vm.userData.flash.rotation.z = Math.random() * 3;
  }

  // ---------------- 렌더 ----------------
  render(cam, viewActor, dt, now) {
    this.camera.position.set(cam.x, cam.y, cam.z);
    this.camera.rotation.set(cam.pitch, cam.yaw, 0, 'YXZ');
    if (Math.abs(this.camera.fov - cam.vfov) > 0.01) {
      this.camera.fov = cam.vfov;
      this.camera.updateProjectionMatrix();
    }
    this._updateFx();
    this.updateViewmodel(cam.showViewmodel ? viewActor : null, dt, now);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    if (cam.showViewmodel && this.vm && this.vm.visible) {
      this.renderer.clearDepth();
      this.renderer.render(this.vmScene, this.vmCamera);
    }
  }
}
