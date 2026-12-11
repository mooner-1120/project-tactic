// 봇 AI: 인지(시야/연막/섬광) → 교전(반응속도·에임 오차·반동 제어) → 목표(설치/해체/사이트 공방) 이동
import { DEG, clamp, dist2, dist3, inRect, wrapAngle, yawPitchTo } from '../../shared/math.js';
import { ARMOR } from '../../shared/config.js';

export const DIFFICULTY = {
  easy: { label: '쉬움', react: [0.55, 0.9], turn: 4.5, err: 0.1, head: 0.12, ctl: 0.35, fov: 60 * DEG, burst: [2, 4] },
  normal: { label: '보통', react: [0.32, 0.55], turn: 7, err: 0.055, head: 0.28, ctl: 0.6, fov: 70 * DEG, burst: [3, 5] },
  hard: { label: '어려움', react: [0.18, 0.3], turn: 11, err: 0.028, head: 0.5, ctl: 0.85, fov: 80 * DEG, burst: [3, 6] },
};

const rnd = (a, b) => a + Math.random() * (b - a);
const rndInt = (a, b) => Math.floor(rnd(a, b + 1));

export class BotBrain {
  constructor(actor, game, diffKey = 'normal') {
    this.a = actor;
    this.g = game;
    this.d = DIFFICULTY[diffKey] || DIFFICULTY.normal;
    this.reset();
  }

  reset() {
    this.path = null;
    this.pi = 0;
    this.goal = null;
    this.goalKey = '';
    this.goalKind = null;
    this.repathAt = 0;
    this.target = null;
    this.targetVisible = false;
    this.reactAt = 0;
    this.aimErr = { y: 0, p: 0 };
    this.errSetAt = 0;
    this.lastSeen = null;
    this.lastSeenAt = -99;
    this.thinkAt = 0;
    this.decideAt = 0;
    this.burstLeft = 0;
    this.pauseUntil = 0;
    this.holdLook = null;
    this.stuck = { x: 0, z: 0, t: 0 };
    this.sidestepUntil = 0;
    this.sidestepDir = null;
    this.assignedSite = null;
    this.approach = null;
    this.approachIdx = 0;
    this.holdSpot = null;
    this.ignore = new Map();
    this.engageSince = 0;
  }

  // ---------- 구매 ----------
  buy() {
    const a = this.a, g = this.g;
    const c = a.credits;
    if (!a.weapons.primary) {
      if (c >= 3900) g.buy(a, Math.random() < 0.15 ? 'marksman' : Math.random() < 0.75 ? 'assault' : 'carbine');
      else if (c >= 2600) g.buy(a, Math.random() < 0.5 ? 'carbine' : 'smgTactical');
      else if (c >= 1700 && Math.random() < 0.5) g.buy(a, Math.random() < 0.6 ? 'smgSmall' : 'shotgun');
      else if (c >= 800 && Math.random() < 0.3) g.buy(a, 'handCannon');
    }
    if (a.weapons.primary && a.armor < 50 && a.credits >= ARMOR.armorHeavy.price) g.buy(a, 'armorHeavy');
    else if (a.armor < 25 && a.credits >= ARMOR.armorLight.price + 200) g.buy(a, 'armorLight');
    a.slot = a.bestSlot();
  }

  // ---------- 메인 업데이트 ----------
  update(dt, now) {
    const a = this.a, g = this.g, m = g.match;
    if (!a.alive) return;
    if (now >= this.thinkAt) {
      this.thinkAt = now + 0.1 + Math.random() * 0.05;
      this.perceive(now);
    }
    const w = a.weapon();
    if (w.def.melee) a.switchTo(a.bestSlot(), now);
    if (a.weapons.primary && a.slot === 'secondary' && !this.targetVisible) a.switchTo('primary', now);

    let wx = 0, wz = 0;
    const blind = now < a.blindUntil;
    const fighting = this.target && this.targetVisible && !blind && (!m || m.phase !== 'buy');
    if (fighting) {
      this.combat(dt, now);
      // 근거리에서는 약간 좌우 이동 (난이도 높을수록 멈춰 쏘기)
    } else {
      a.scoped = false;
      if (blind) {
        // 섬광 맞으면 뒤로 물러남
        wx = Math.sin(a.yaw) * 0.6; wz = Math.cos(a.yaw) * 0.6;
      } else {
        if (now >= this.decideAt) { this.decideAt = now + 0.5; this.decideGoal(now); }
        [wx, wz] = this.navigate(dt, now);
      }
      // 교전 중 아니면 재장전
      const cw = a.weapon();
      if (!cw.reloading && cw.mag < cw.def.mag * 0.5 && cw.reserve > 0 && !this.targetVisible) cw.startReload(now);
    }
    if (m && m.phase === 'buy') { wx = 0; wz = 0; }
    if (a.doingAction) { wx = 0; wz = 0; }
    a.walking = false;
    a.crouch = a.doingAction;
    a.move(g.world, wx, wz, false, dt, now);
  }

  // ---------- 인지 ----------
  perceive(now) {
    const a = this.a, g = this.g;
    const eye = a.eye();
    let best = null, bestD = Infinity;
    if (now >= a.blindUntil) {
      for (const e of g.actors) {
        if (!e.alive || e.team === a.team) continue;
        const d = dist3(eye, e.pos);
        if (d > 55) continue;
        if (this.ignore.get(e) > now) continue;
        const yp = yawPitchTo(eye, e.chest());
        const dy = Math.abs(wrapAngle(yp.yaw - a.yaw));
        const hitBy = a.lastDamage && now - a.lastDamage.time < 1.5 && a.lastDamage.by === e;
        const tracking = this.target === e && now - this.lastSeenAt < 1;
        if (dy > this.d.fov && d > 5 && !hitBy && !tracking) continue;
        const h = e.head();
        let vis = g.world.segmentClear(eye, h);
        if (!vis) vis = g.world.segmentClear(eye, e.chest());
        if (!vis) continue;
        if (d < bestD) { best = e; bestD = d; }
      }
      if (!best) {
        for (const ent of g.abilities.enemyTargets(a.team)) {
          const d = dist3(eye, ent.pos);
          if (d > 40) continue;
          const yp = yawPitchTo(eye, ent.pos);
          if (Math.abs(wrapAngle(yp.yaw - a.yaw)) > this.d.fov && d > 4) continue;
          if (!g.world.segmentClear(eye, ent.pos)) continue;
          if (d < bestD) { best = ent; bestD = d; }
        }
      }
    }
    // 피격 시 공격자 방향으로 회전
    if (!best && a.lastDamage && now - a.lastDamage.time < 0.5 && a.lastDamage.from) {
      const yp = yawPitchTo(a.pos, a.lastDamage.from);
      a.yaw += clamp(wrapAngle(yp.yaw - a.yaw), -0.5, 0.5);
    }
    if (best) {
      if (this.target !== best) {
        this.target = best;
        this.engageSince = now;
        const [r0, r1] = this.d.react;
        this.reactAt = now + rnd(r0, r1) * (bestD < 8 ? 0.8 : 1);
        const e = this.d.err * (1 + Math.min(bestD, 40) / 40);
        const ang = Math.random() * Math.PI * 2;
        this.aimErr = { y: Math.cos(ang) * e * 3, p: Math.sin(ang) * e * 2 };
        this.errSetAt = now;
        this.aimHead = Math.random() < this.d.head;
        this.burstLeft = rndInt(...this.d.burst);
      }
      this.targetVisible = true;
      this.lastSeen = { x: best.pos.x, y: best.pos.y, z: best.pos.z };
      this.lastSeenAt = now;
      if (!best.isDeployable) g.spot(best, a.team, now);
    } else {
      this.targetVisible = false;
      if (this.target && (now - this.lastSeenAt > 2.5 || this.target.alive === false)) this.target = null;
    }
  }

  // ---------- 교전 ----------
  combat(dt, now) {
    const a = this.a, g = this.g, t = this.target;
    const w = a.weapon();
    const eye = a.eye();
    const tp = t.isDeployable ? t.pos : this.aimHead ? t.head() : t.chest();
    const yp = yawPitchTo(eye, tp);
    const dist = dist3(eye, tp);
    const k = Math.max(0.12, 1 - (now - this.errSetAt) / 0.8);
    const desiredYaw = yp.yaw + this.aimErr.y * k;
    const desiredPitch = yp.pitch + this.aimErr.p * k - w.recoilPitch * DEG * this.d.ctl;
    const maxTurn = this.d.turn * dt;
    a.yaw += clamp(wrapAngle(desiredYaw - a.yaw), -maxTurn, maxTurn);
    a.pitch += clamp(desiredPitch - a.pitch, -maxTurn, maxTurn);
    if (w.def.sniper) a.scoped = true;
    // 장거리 대치가 길어지면 교전을 잠시 포기하고 목표로 이동 (라운드 정체 방지)
    if (!t.isDeployable && dist > 28 && now - this.engageSince > 3.5 && !w.def.sniper) {
      this.ignore.set(t, now + 4);
      this.target = null;
      this.targetVisible = false;
      return;
    }

    if (w.mag === 0 && !w.def.melee) {
      if (!w.reloading && !w.startReload(now)) {
        if (a.slot === 'primary') a.switchTo('secondary', now);
        else a.switchTo('melee', now);
      }
      return;
    }
    if (now < this.reactAt || now < this.pauseUntil || w.reloading || now < a.switchUntil) return;
    const off = Math.abs(wrapAngle(desiredYaw - a.yaw)) + Math.abs(desiredPitch - a.pitch);
    const tol = Math.max(0.015, 0.35 / Math.max(dist, 1));
    if (off > tol * 2.5) return;
    if (!w.canFire(now)) return;
    // 이동 정확도를 위해 거의 멈췄을 때만 사격 (카운터 스트레이프)
    if (Math.hypot(a.vel.x, a.vel.z) > 2.2 && w.def.moveSpread > 0.03) return;
    g.fire(a);
    if (w.def.auto) {
      this.burstLeft--;
      if (this.burstLeft <= 0) {
        this.pauseUntil = now + rnd(0.18, 0.4) + (dist > 25 ? 0.2 : 0);
        this.burstLeft = dist > 25 ? rndInt(2, 3) : rndInt(...this.d.burst);
      }
    } else {
      this.pauseUntil = now + rnd(0.05, 0.2);
    }
  }

  // ---------- 목표 결정 ----------
  decideGoal(now) {
    const a = this.a, g = this.g, m = g.match;
    if (!m) return;
    if (m.phase === 'buy' || m.phase === 'end' || m.phase === 'over') { this.setGoal(null); return; }
    const side = m.sideOf(a.team);
    const core = m.core;
    const plan = g.teamPlan[a.team];

    // 최근 본 적 추적
    if (this.target && !this.targetVisible && now - this.lastSeenAt < 2.5 && !a.hasCore && this.lastSeen &&
        !(side === 'def' && core.planted)) {
      this.setGoal(this.lastSeen, 'chase', `chase${Math.round(this.lastSeen.x)},${Math.round(this.lastSeen.z)}`);
      return;
    }

    if (side === 'atk') {
      if (core.planted) {
        if (!this.holdSpot || dist2(this.holdSpot, core.plantPos) > 12) {
          this.holdSpot = g.nav.randomNear(core.plantPos.x, core.plantPos.z, 8);
          this.holdLook = core.plantPos;
        }
        this.setGoal(this.holdSpot, 'hold', 'post' + this.holdSpot.x + ',' + this.holdSpot.z);
        return;
      }
      if (a.hasCore) {
        const site = g.map.sites[plan.site];
        if (!this.plantSpot || plan.site !== this.plantSite) {
          this.plantSite = plan.site;
          this.plantSpot = g.nav.randomIn({ min: { x: site.min.x + 3, z: site.min.z + 3 }, max: { x: site.max.x - 3, z: site.max.z - 3 } });
        }
        // 실행 시간 전에는 대기 지점까지만
        if (now < plan.executeAt && this._stageGoal(plan, now)) return;
        this.setGoal(this.plantSpot, 'plant', 'plant' + this.plantSite);
        return;
      }
      if (core.dropPos && g.nearestAttackerToCore() === a) {
        this.setGoal(core.dropPos, 'pickup', 'pickup' + Math.round(core.dropPos.x) + Math.round(core.dropPos.z));
        return;
      }
      if (now < plan.executeAt && this._stageGoal(plan, now)) return;
      const site = g.map.sites[plan.site];
      if (!this.pushSpot || this.pushSite !== plan.site) {
        this.pushSite = plan.site;
        this.pushSpot = g.nav.randomIn(site);
      }
      this.holdLook = null;
      this.setGoal(this.pushSpot, 'push', 'push' + plan.site + this.pushSpot.x);
      return;
    }

    // 수비
    if (core.planted) {
      this.setGoal(core.plantPos, 'defuse', 'defuse');
      return;
    }
    if (!this.assignedSite) this.assignedSite = plan.assign.get(a.id) || 'A';
    // 정보 기반 로테이션
    const intel = g.intel[a.team];
    if (intel && now - intel.time < 4) {
      for (const [k, s] of Object.entries(g.map.sites)) {
        if (k !== this.assignedSite && inRect(intel.pos, s, 10) && Math.random() < 0.35) {
          this.assignedSite = k;
          this.holdSpot = null;
        }
      }
    }
    const site = g.map.sites[this.assignedSite];
    if (!this.holdSpot || this.holdSite !== this.assignedSite) {
      this.holdSite = this.assignedSite;
      this.holdSpot = g.nav.randomIn(site);
      const entry = site.entries[Math.floor(Math.random() * site.entries.length)];
      this.holdLook = { x: entry.x, y: 1.5, z: entry.z };
    }
    this.setGoal(this.holdSpot, 'hold', 'hold' + this.holdSite + this.holdSpot.x + ',' + this.holdSpot.z);
  }

  _stageGoal(plan) {
    if (!this.approach || this.approachSite !== plan.site) {
      this.approachSite = plan.site;
      const opts = this.g.map.sites[plan.site].approaches;
      this.approach = opts[Math.floor(Math.random() * opts.length)];
    }
    const stage = this.approach[0];
    if (!this.stageSpot || this.stageFor !== stage) {
      this.stageFor = stage;
      this.stageSpot = this.g.nav.randomNear(stage.x, stage.z, 3);
    }
    this.holdLook = { x: this.approach[1].x, y: 1.5, z: this.approach[1].z };
    this.setGoal(this.stageSpot, 'stage', 'stage' + this.stageSpot.x + ',' + this.stageSpot.z);
    return true;
  }

  setGoal(p, kind, key) {
    if (!p) { this.goal = null; this.goalKind = null; this.goalKey = ''; this.path = null; return; }
    if (key === this.goalKey && this.path) return;
    this.goal = { x: p.x, z: p.z };
    this.goalKind = kind;
    this.goalKey = key;
    this.repathAt = 0;
  }

  // ---------- 이동 ----------
  navigate(dt, now) {
    const a = this.a, g = this.g;
    if (!this.goal) { this._lookAt(dt, this.holdLook); return [0, 0]; }

    if (now >= this.repathAt) {
      this.path = g.nav.findPath(a.pos.x, a.pos.z, this.goal.x, this.goal.z);
      this.pi = 0;
      this.repathAt = now + 2.5 + Math.random();
    }
    const arrived = dist2(a.pos, this.goal) < 0.9;
    if (arrived || !this.path || this.pi >= this.path.length) {
      this._atGoal(dt, now);
      return [0, 0];
    }
    // 경로 따라가기 (+ 직선으로 갈 수 있으면 건너뛰기)
    let wp = this.path[this.pi];
    if (dist2(a.pos, wp) < 0.7) { this.pi++; wp = this.path[this.pi]; if (!wp) return [0, 0]; }
    if (this.pi + 1 < this.path.length && g.world.segmentWalkable(a.pos.x, a.pos.z, this.path[this.pi + 1].x, this.path[this.pi + 1].z, 0.4, true)) {
      this.pi++; wp = this.path[this.pi];
    }
    let dx = wp.x - a.pos.x, dz = wp.z - a.pos.z;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;

    // 끼임 감지
    if (now - this.stuck.t > 1) {
      if (Math.hypot(a.pos.x - this.stuck.x, a.pos.z - this.stuck.z) < 0.3) {
        this.repathAt = 0;
        this.sidestepUntil = now + 0.5;
        const s = Math.random() < 0.5 ? 1 : -1;
        this.sidestepDir = { x: -dz * s, z: dx * s };
      }
      this.stuck = { x: a.pos.x, z: a.pos.z, t: now };
    }
    if (now < this.sidestepUntil && this.sidestepDir) { dx = this.sidestepDir.x; dz = this.sidestepDir.z; }

    // 이동 방향 바라보기
    const yaw = Math.atan2(-dx, -dz);
    const turn = 6 * dt;
    a.yaw += clamp(wrapAngle(yaw - a.yaw), -turn, turn);
    a.pitch += clamp(-a.pitch, -turn, turn);
    return [dx, dz];
  }

  _atGoal(dt, now) {
    const a = this.a, m = this.g.match;
    switch (this.goalKind) {
      case 'plant':
        if (!m.tryPlant(a, dt)) this.plantSpot = null; // 사이트 밖이면 다시 선택
        break;
      case 'defuse':
        if (!this.targetVisible) m.tryDefuse(a, dt);
        break;
      case 'chase':
        this.target = null;
        this.setGoal(null);
        break;
      default:
        this._lookAt(dt, this.holdLook);
    }
  }

  _lookAt(dt, p) {
    if (!p) return;
    const a = this.a;
    const yp = yawPitchTo(a.eye(), { x: p.x, y: p.y ?? 1.5, z: p.z });
    const turn = 4 * dt;
    a.yaw += clamp(wrapAngle(yp.yaw - a.yaw), -turn, turn);
    a.pitch += clamp(yp.pitch - a.pitch, -turn, turn);
  }
}

export const BOT_NAMES = ['Kestrel', 'Juno', 'Ash', 'Rook', 'Nova', 'Brick', 'Echo', 'Pike', 'Vega', 'Moss', 'Flint', 'Wren', 'Orca', 'Drift', 'Quill'];
