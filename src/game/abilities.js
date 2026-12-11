// 요원 스킬 구현 (기획서 8장). 모든 스킬은 카운터가 존재: 파괴 가능 / 시야로 피할 수 있음 / 시간 제한.
import { AGENTS } from '../../shared/agents.js';
import { clamp, dirFromYawPitch, dist2, dist3, normalize, pointSegDist2D, rayAABB, wrapAngle, yawPitchTo, spreadDir } from '../../shared/math.js';

const TURRET_GUN = {
  id: 'turretGun', name: '자동 터렛', dmg: { head: 12, body: 8, leg: 7 }, range: 30, pen: 0, falloff: null,
};

let ENT_ID = 1;

export class AbilitySystem {
  constructor(game) {
    this.g = game;
    this.entities = [];
    this.pending = [];
  }

  clear() {
    for (const e of this.entities) e.alive = false;
    this.entities = [];
    this.pending = [];
    this.g.world.smokes.length = 0;
    this.g.world.dynamic.length = 0;
  }

  _aim(actor, range) {
    const eye = actor.eye();
    const d = dirFromYawPitch(actor.yaw, actor.pitch);
    const hit = this.g.world.raycast(eye, d, range);
    const t = hit ? hit.t : range;
    return { eye, d, hit, t, point: { x: eye.x + d.x * t, y: eye.y + d.y * t, z: eye.z + d.z * t } };
  }

  _flatDir(actor) {
    return { x: -Math.sin(actor.yaw), y: 0, z: -Math.cos(actor.yaw) };
  }

  canUse(actor, key) {
    const ab = AGENTS[actor.agentId].abilities[key];
    if (!ab || !actor.alive) return false;
    if (ab.kind === 'ult') return actor.ult >= ab.cost;
    return actor.charges[key] > 0;
  }

  use(actor, key, wish) {
    const g = this.g;
    const ab = AGENTS[actor.agentId].abilities[key];
    if (!ab || !actor.alive) return false;
    if (g.match && (g.match.phase === 'buy' || g.match.phase === 'over')) {
      if (actor.human) g.toast(actor, '구매 단계에는 스킬을 쓸 수 없습니다');
      return false;
    }
    if (!this.canUse(actor, key)) {
      if (actor.human) g.toast(actor, ab.kind === 'ult' ? `궁극기 포인트 부족 (${actor.ult}/${ab.cost})` : `${ab.name}: 충전 없음`);
      return false;
    }
    const ok = this[ab.id](actor, ab, wish);
    if (ok === false) return false;
    if (ab.kind === 'ult') actor.ult = 0;
    else {
      actor.charges[key]--;
      if (actor.abilityBought[key] > 0) actor.abilityBought[key]--;
      if (ab.kind === 'free') actor.cdReady[key] = g.now + ab.cooldown;
    }
    g.emit({ k: 'snd', n: 'ability', id: ab.id, to: actor.id });
    return true;
  }

  // ---------------- 볼트 ----------------
  flash(actor) {
    const eye = actor.eye();
    const d = dirFromYawPitch(actor.yaw, actor.pitch);
    this.entities.push({
      id: ENT_ID++, type: 'flashProj', alive: true, owner: actor, team: actor.team,
      pos: { x: eye.x + d.x * 0.5, y: eye.y + d.y * 0.5, z: eye.z + d.z * 0.5 },
      vel: { x: d.x * 15, y: d.y * 15 + 3.5, z: d.z * 15 },
      explodeAt: this.g.now + 0.75,
    });
  }

  dash(actor, ab, wish) {
    let dir = wish && (wish.x || wish.z) ? { x: wish.x, z: wish.z } : this._flatDir(actor);
    const l = Math.hypot(dir.x, dir.z) || 1;
    actor.dashDir = { x: dir.x / l, z: dir.z / l };
    actor.dashUntil = this.g.now + 0.18;
  }

  barrier(actor) {
    const f = this._flatDir(actor);
    const eye = actor.eye();
    const hit = this.g.world.raycast({ x: eye.x, y: actor.pos.y + 1, z: eye.z }, f, 6, false);
    const dist = clamp(hit ? hit.t - 0.6 : 4, 1.5, 4);
    const cx = actor.pos.x + f.x * dist, cz = actor.pos.z + f.z * dist;
    const alongX = Math.abs(f.z) >= Math.abs(f.x); // 정면이 z축이면 벽은 x축으로 길게
    const hw = 1.7, ht = 0.15;
    const box = {
      min: { x: cx - (alongX ? hw : ht), y: actor.pos.y, z: cz - (alongX ? ht : hw) },
      max: { x: cx + (alongX ? hw : ht), y: actor.pos.y + 2.2, z: cz + (alongX ? ht : hw) },
      mat: 'shield', alive: true, hp: 600, maxHp: 600, team: actor.team, id: 'd' + ENT_ID,
    };
    this.g.world.dynamic.push(box);
    this.entities.push({ id: ENT_ID++, type: 'barrier', alive: true, box, team: actor.team, until: this.g.now + 20 });
  }

  overdrive(actor) {
    actor.overdriveUntil = this.g.now + 10;
    if (actor.human) this.g.message('오버드라이브', '이동·연사·재장전 속도 증가', '#ffb020', 1.5, actor);
  }

  // ---------------- 레이다 ----------------
  drone(actor) {
    const eye = actor.eye();
    const f = this._flatDir(actor);
    this.entities.push({
      id: ENT_ID++, type: 'drone', alive: true, owner: actor, team: actor.team, isDeployable: true,
      pos: { x: eye.x + f.x * 0.8, y: eye.y - 0.2, z: eye.z + f.z * 0.8 }, dir: f, speed: 7,
      hp: 20, until: this.g.now + 7, nextPulse: this.g.now + 0.3,
    });
  }

  sonar(actor) {
    const g = this.g;
    g.view.ring(actor.pos, 22, 0x2ee6c8, 0.9);
    for (const e of g.actors) {
      if (!e.alive || e.team === actor.team) continue;
      if (dist3(e.pos, actor.pos) <= 22) this.reveal(e, 2.5);
    }
  }

  tracker(actor) {
    const g = this.g;
    const a = this._aim(actor, 80);
    let best = null;
    for (const e of g.actors) {
      if (!e.alive || e.team === actor.team) continue;
      for (const hb of e.hitboxes()) {
        const r = rayAABB(a.eye, a.d, hb.min, hb.max, a.t);
        if (r && r.t >= 0 && (!best || r.t < best.t)) best = { t: r.t, e };
      }
    }
    const end = best ? { x: a.eye.x + a.d.x * best.t, y: a.eye.y + a.d.y * best.t, z: a.eye.z + a.d.z * best.t } : a.point;
    g.view.tracer(g.muzzleOf(actor), end, 0x2ee6c8, 0.35);
    if (best) {
      this.reveal(best.e, 6);
      if (actor.human) g.toast(actor, `${best.e.name} 추적 중`);
    }
  }

  scan(actor) {
    const g = this.g;
    const pulse = () => {
      g.view.ring(actor.pos, 90, 0x2ee6c8, 1.6);
      for (const e of g.actors) if (e.alive && e.team !== actor.team) this.reveal(e, 3);
    };
    pulse();
    this.pending.push({ at: g.now + 4, fn: pulse });
    g.teamMessage(actor.team, '전장 스캔', '적 위치가 표시됩니다');
  }

  reveal(e, dur) {
    e.revealedUntil = Math.max(e.revealedUntil, this.g.now + dur);
    this.g.spot(e, 1 - e.team, this.g.now, dur);
  }

  // ---------------- 미스트 ----------------
  _addSmoke(actor, pos, r, dur, kind) {
    const g = this.g;
    if (kind === 'smoke') {
      const mine = g.world.smokes.filter((s) => s.owner === actor && s.kind === 'smoke');
      if (mine.length >= 2) mine[0].until = g.now + 0.4;
    }
    const s = { id: ENT_ID++, pos, r, scale: 0, born: g.now, until: g.now + dur, owner: actor, team: actor.team, kind };
    g.world.smokes.push(s);
    return s;
  }

  smoke(actor) {
    const a = this._aim(actor, 45);
    const c = { x: a.point.x - a.d.x * 0.8, y: 0, z: a.point.z - a.d.z * 0.8 };
    c.y = clamp(a.point.y - a.d.y * 0.8, 1.3, 6);
    if (a.hit && a.hit.ground) c.y = 1.3;
    this._addSmoke(actor, c, 4.2, 15, 'smoke');
  }

  smokeMove(actor) {
    const g = this.g;
    const a = this._aim(actor, 45);
    let best = null, bestAng = Infinity;
    for (const s of g.world.smokes) {
      if (s.owner !== actor || s.kind !== 'smoke' || s.until - g.now < 1) continue;
      const yp = yawPitchTo(a.eye, s.pos);
      const ang = Math.abs(wrapAngle(yp.yaw - actor.yaw)) + Math.abs(yp.pitch - actor.pitch) * 0.5;
      if (ang < bestAng) { bestAng = ang; best = s; }
    }
    if (!best) {
      if (actor.human) g.toast(actor, '이동할 연막이 없습니다');
      return false;
    }
    let to = { x: a.point.x - a.d.x * 0.8, y: 1.3, z: a.point.z - a.d.z * 0.8 };
    const d = dist2(best.pos, to);
    if (d > 18) {
      const k = 18 / d;
      to = { x: best.pos.x + (to.x - best.pos.x) * k, y: 1.3, z: best.pos.z + (to.z - best.pos.z) * k };
    }
    best.move = { from: { ...best.pos }, to, t0: g.now, dur: 0.8 };
  }

  cloud(actor) {
    const a = this._aim(actor, 40);
    const c = { x: a.point.x - a.d.x * 1.5, y: 1.5, z: a.point.z - a.d.z * 1.5 };
    this._addSmoke(actor, c, 7, 6, 'cloud');
  }

  smokeWall(actor) {
    const f = this._flatDir(actor);
    for (let i = 0; i < 16; i++) {
      const d = 2 + i * 2.2;
      this._addSmoke(actor, { x: actor.pos.x + f.x * d, y: 1.6, z: actor.pos.z + f.z * d }, 2.4, 15, 'wall');
    }
  }

  // ---------------- 가드 ----------------
  tripwire(actor) {
    const g = this.g;
    const a = this._aim(actor, 10);
    if (!a.hit || a.hit.ground || a.hit.axis === 'y') {
      if (actor.human) g.toast(actor, '벽을 조준해서 설치하세요 (10m 이내)');
      return false;
    }
    const n = { x: 0, y: 0, z: 0 };
    n[a.hit.axis] = a.hit.sign;
    const y = actor.pos.y + 0.45;
    const start = { x: a.point.x + n.x * 0.05, y, z: a.point.z + n.z * 0.05 };
    const hit2 = g.world.raycast(start, n, 14, false);
    if (!hit2) {
      if (actor.human) g.toast(actor, '반대편 벽이 너무 멉니다');
      return false;
    }
    const end = { x: start.x + n.x * hit2.t, y, z: start.z + n.z * hit2.t };
    this.entities.push({ id: ENT_ID++, type: 'tripwire', alive: true, a: start, b: end, y, team: actor.team, owner: actor });
  }

  heal(actor) {
    const g = this.g;
    const a = this._aim(actor, 15);
    let target = null, bestT = a.t;
    for (const e of g.actors) {
      if (!e.alive || e === actor || e.team !== actor.team || e.hp >= 100) continue;
      for (const hb of e.hitboxes()) {
        const r = rayAABB(a.eye, a.d, hb.min, hb.max, bestT);
        if (r && r.t >= 0) { bestT = r.t; target = e; }
      }
    }
    if (!target) target = actor.hp < 100 ? actor : null;
    if (!target) {
      if (actor.human) g.toast(actor, '회복할 대상이 없습니다');
      return false;
    }
    target.healPool = 60;
    if (actor.human) g.toast(actor, target === actor ? '자가 회복' : `${target.name} 회복`);
  }

  turret(actor) {
    const g = this.g;
    const f = this._flatDir(actor);
    let d = 1.2;
    const y = actor.pos.y;
    while (d > 0.5 && g.world.overlapAny(actor.pos.x + f.x * d - 0.3, y + 0.05, actor.pos.z + f.z * d - 0.3, actor.pos.x + f.x * d + 0.3, y + 0.9, actor.pos.z + f.z * d + 0.3)) d -= 0.2;
    this.entities.push({
      id: ENT_ID++, type: 'turret', alive: true, owner: actor, team: actor.team, isDeployable: true,
      pos: { x: actor.pos.x + f.x * d, y: y + 0.45, z: actor.pos.z + f.z * d }, base: y,
      yaw: actor.yaw, aimYaw: actor.yaw, hp: 120, nextShot: g.now + 0.8,
    });
  }

  sanctuary(actor) {
    this.entities.push({ id: ENT_ID++, type: 'zone', alive: true, pos: { ...actor.pos }, r: 8, until: this.g.now + 12, team: actor.team });
    this.g.teamMessage(actor.team, '방호 구역', '구역 안에서 받는 피해 50% 감소');
  }

  // ---------------- 공용 ----------------
  /** 사격 가능한 상대 설치물 (터렛, 드론) */
  enemyTargets(team) {
    return this.entities.filter((e) => e.alive && e.isDeployable && e.team !== team);
  }

  hitbox(e) {
    const s = e.type === 'turret' ? 0.3 : 0.25;
    const lo = e.type === 'turret' ? e.base : e.pos.y - 0.15;
    const hi = e.type === 'turret' ? e.base + 0.9 : e.pos.y + 0.15;
    return { min: { x: e.pos.x - s, y: lo, z: e.pos.z - s }, max: { x: e.pos.x + s, y: hi, z: e.pos.z + s } };
  }

  damageEntity(e, dmg) {
    e.hp -= dmg;
    if (e.hp <= 0 && e.alive) {
      e.alive = false;
      this.g.view.puff(e.pos, 0xffaa33, 6);
      this.g.audio.breakSound(e.pos, this.g.listener());
    }
  }

  damageMult(victim) {
    for (const e of this.entities) {
      if (e.type === 'zone' && e.alive && e.team === victim.team && dist2(e.pos, victim.pos) <= e.r) return 0.5;
    }
    return 1;
  }

  update(dt, now) {
    const g = this.g;
    // 무료 스킬 쿨타임 충전
    for (const a of g.actors) {
      const ag = AGENTS[a.agentId];
      for (const k of ['Q', 'E', 'C']) {
        const ab = ag.abilities[k];
        if (ab.kind === 'free' && a.charges[k] < ab.max && now >= a.cdReady[k]) a.charges[k]++;
      }
      a.ult = Math.min(a.ult, AGENTS[a.agentId].abilities.X.cost);
    }

    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (now >= this.pending[i].at) { const p = this.pending.splice(i, 1)[0]; p.fn(); }
    }

    // 연막
    const smokes = g.world.smokes;
    for (let i = smokes.length - 1; i >= 0; i--) {
      const s = smokes[i];
      const life = now - s.born, left = s.until - now;
      s.scale = clamp(Math.min(life / 0.5, left / 0.6), 0, 1);
      if (s.move) {
        const t = clamp((now - s.move.t0) / s.move.dur, 0, 1);
        s.pos.x = s.move.from.x + (s.move.to.x - s.move.from.x) * t;
        s.pos.y = s.move.from.y + (s.move.to.y - s.move.from.y) * t;
        s.pos.z = s.move.from.z + (s.move.to.z - s.move.from.z) * t;
        if (t >= 1) s.move = null;
      }
      if (left <= 0) smokes.splice(i, 1);
    }

    for (const e of this.entities) {
      if (!e.alive) continue;
      switch (e.type) {
        case 'flashProj': this._updateFlash(e, dt, now); break;
        case 'drone': this._updateDrone(e, dt, now); break;
        case 'turret': this._updateTurret(e, dt, now); break;
        case 'tripwire': this._updateTripwire(e, now); break;
        case 'barrier':
          if (now >= e.until || e.box.hp <= 0) { e.alive = false; e.box.alive = false; if (e.box.hp <= 0) g.view.puff({ x: (e.box.min.x + e.box.max.x) / 2, y: e.box.min.y + 1, z: (e.box.min.z + e.box.max.z) / 2 }, 0x5fd3ff, 10); }
          break;
        case 'zone':
          if (now >= e.until) e.alive = false;
          break;
      }
    }
    this.entities = this.entities.filter((e) => e.alive);
    g.world.dynamic = g.world.dynamic.filter((b) => b.alive);
  }

  _updateFlash(e, dt, now) {
    const g = this.g;
    e.vel.y -= 14 * dt;
    const sp = Math.hypot(e.vel.x, e.vel.y, e.vel.z);
    if (sp > 0.01) {
      const d = { x: e.vel.x / sp, y: e.vel.y / sp, z: e.vel.z / sp };
      const hit = g.world.raycast(e.pos, d, sp * dt + 0.1);
      if (hit) {
        e.pos.x += d.x * Math.max(0, hit.t - 0.1); e.pos.y += d.y * Math.max(0, hit.t - 0.1); e.pos.z += d.z * Math.max(0, hit.t - 0.1);
        e.vel[hit.axis] *= -0.4;
        e.vel.x *= 0.6; e.vel.z *= 0.6;
      } else {
        e.pos.x += e.vel.x * dt; e.pos.y += e.vel.y * dt; e.pos.z += e.vel.z * dt;
      }
    }
    if (now < e.explodeAt) return;
    e.alive = false;
    g.view.flashBurst(e.pos);
    g.audio.flashBang(e.pos, g.listener());
    for (const a of g.actors) {
      if (!a.alive) continue;
      if (a === e.owner && !(a.human && g.settings.flashSelf)) continue;
      const eye = a.eye();
      const dist = dist3(eye, e.pos);
      if (dist > 45 || !g.world.segmentClear(eye, e.pos)) continue;
      const to = normalize({ x: e.pos.x - eye.x, y: e.pos.y - eye.y, z: e.pos.z - eye.z });
      const look = dirFromYawPitch(a.yaw, a.pitch);
      const dot = to.x * look.x + to.y * look.y + to.z * look.z;
      const dur = dot > 0.5 ? 2.0 : dot > 0.1 ? 1.2 : dot > -0.2 ? 0.35 : 0;
      if (dur > 0 && a.blindUntil < now + dur) { a.blindUntil = now + dur; a.blindDur = dur; }
    }
  }

  _updateDrone(e, dt, now) {
    const g = this.g;
    if (now >= e.until) { e.alive = false; g.view.puff(e.pos, 0x2ee6c8, 4); return; }
    if (e.speed > 0) {
      const hit = g.world.raycast(e.pos, e.dir, e.speed * dt + 0.4);
      if (hit) e.speed = 0;
      else { e.pos.x += e.dir.x * e.speed * dt; e.pos.z += e.dir.z * e.speed * dt; }
    }
    if (now >= e.nextPulse) {
      e.nextPulse = now + 0.5;
      for (const a of g.actors) {
        if (!a.alive || a.team === e.team) continue;
        if (dist3(a.pos, e.pos) < 12 && g.world.segmentClear(e.pos, a.chest())) this.reveal(a, 2.5);
      }
    }
  }

  _updateTurret(e, dt, now) {
    const g = this.g;
    const head = { x: e.pos.x, y: e.base + 0.75, z: e.pos.z };
    let best = null, bestD = 30;
    for (const a of g.actors) {
      if (!a.alive || a.team === e.team) continue;
      const c = a.chest();
      const d = dist3(head, c);
      if (d > bestD) continue;
      const yp = yawPitchTo(head, c);
      if (Math.abs(wrapAngle(yp.yaw - e.yaw)) > Math.PI / 3) continue;
      if (!g.world.segmentClear(head, c)) continue;
      best = a; bestD = d;
    }
    if (!best) { e.aimYaw += clamp(wrapAngle(e.yaw - e.aimYaw), -dt * 2, dt * 2); return; }
    const yp = yawPitchTo(head, best.chest());
    e.aimYaw += clamp(wrapAngle(yp.yaw - e.aimYaw), -dt * 5, dt * 5);
    if (now < e.nextShot || Math.abs(wrapAngle(yp.yaw - e.aimYaw)) > 0.15) return;
    e.nextShot = now + 0.2;
    const dir = spreadDir(dirFromYawPitch(e.aimYaw, yp.pitch), 0.03);
    const shooter = { team: e.team, owner: e.owner, isTurret: true, pos: head, name: '자동 터렛' };
    const res = g.traceShot(shooter, head, dir, TURRET_GUN);
    g.view.tracer(head, res.end, 0x9dff7a, 0.5);
    g.audio.shot({ category: 'turret' }, head, g.listener(), false);
  }

  _updateTripwire(e, now) {
    const g = this.g;
    for (const a of g.actors) {
      if (!a.alive || a.team === e.team) continue;
      if (Math.abs(a.pos.y + 0.45 - e.y) > 0.8) continue;
      if (pointSegDist2D(a.pos.x, a.pos.z, e.a.x, e.a.z, e.b.x, e.b.z) < 0.35) {
        e.alive = false;
        this.reveal(a, 4);
        a.slowUntil = now + 3;
        g.audio.alarm(a.pos, g.listener());
        g.teamMessage(e.team, '트립 와이어 작동', `${a.name} 감지`);
        return;
      }
    }
  }
}

