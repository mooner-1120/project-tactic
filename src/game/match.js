// 라운드 / 경제 / 코어 상태 머신 (기획서 3.1, 4, 5장)
import { RULES, ECONOMY, lossReward, matchWinner, ULT_POINTS, PLAYER } from '../../shared/config.js';
import { WEAPONS } from '../../shared/weapons.js';
import { AGENTS } from '../../shared/agents.js';
import { inRect, dist2 } from '../../shared/math.js';
import { WeaponInstance } from './weapon.js';

export class Match {
  constructor(game, modeKey, playerStartSide) {
    this.g = game;
    this.modeKey = modeKey;
    this.mode = RULES.modes[modeKey];
    this.round = 0;
    this.score = [0, 0];
    this.lossStreak = [0, 0];
    this.sides = [playerStartSide, playerStartSide === 'atk' ? 'def' : 'atk'];
    this.phase = 'pre';
    this.phaseEnd = 0;
    this.core = this._newCore();
    this.history = [];
    this.winner = -1;
  }

  _newCore() {
    return { carrier: null, dropPos: null, planted: false, plantPos: null, site: null, plantedAt: 0, explodeAt: 0, nextBeep: 0, exploded: false };
  }

  sideOf(team) { return this.sides[team]; }
  teamOfSide(side) { return this.sides[0] === side ? 0 : 1; }
  get overtime() { return this.round > this.mode.halfRounds * 2; }
  get timeLeft() { return Math.max(0, this.phaseEnd - this.g.now); }

  start() {
    for (const a of this.g.actors) a.credits = ECONOMY.start;
    this.startRound();
  }

  startRound() {
    const g = this.g;
    this.round++;
    const H = this.mode.halfRounds;
    const halfSwap = this.round === H + 1;
    const otSwap = this.round > 2 * H;
    if (halfSwap || otSwap) this.sides.reverse();

    for (const a of g.actors) {
      const survived = a.alive && this.round > 1 && !halfSwap;
      if (!survived) {
        a.weapons.primary = null;
        a.weapons.secondary = new WeaponInstance(WEAPONS.pistol);
        a.armor = 0;
      }
      if (halfSwap) {
        a.credits = ECONOMY.start;
        a.charges.Q = 0; a.charges.C = 0;
      }
      if (this.overtime) a.credits = ECONOMY.overtime;
      for (const slot of ['primary', 'secondary']) {
        const w = a.weapons[slot];
        if (w) { w.mag = w.def.mag; w.reserve = w.def.reserve; w.reloading = false; w.spray = 0; w.recoilPitch = 0; w.recoilYaw = 0; }
      }
      a.hp = PLAYER.hp;
      a.alive = true;
      a.hasCore = false;
      a.plantProgress = 0;
      a.defuseProgress = 0;
      a.spotted = [0, 0];
      a.blindUntil = a.revealedUntil = a.slowUntil = a.dashUntil = a.overdriveUntil = 0;
      a.healPool = 0;
      a.roundKills = 0;
      a.scoped = false;
      a.crouch = false;
      a.killer = null;
      a.lastDamage = null;
      a.abilityBought = { Q: 0, C: 0 };
      a.armorBoughtRound = -1;
      a.slot = a.bestSlot();
      // 무료 스킬 충전
      const ag = AGENTS[a.agentId];
      for (const k of ['Q', 'E', 'C']) if (ag.abilities[k].kind === 'free') { a.charges[k] = ag.abilities[k].max; a.cdReady[k] = 0; }
    }

    this._spawnSide('atk');
    this._spawnSide('def');

    this.core = this._newCore();
    const attackers = g.actors.filter((a) => this.sideOf(a.team) === 'atk');
    const carrier = attackers[Math.floor(Math.random() * attackers.length)];
    if (carrier) { carrier.hasCore = true; this.core.carrier = carrier; }

    this.phase = 'buy';
    this.phaseEnd = g.now + RULES.buyTime;
    g.onRoundStart({ halfSwap, otSwap });
  }

  _spawnSide(side) {
    const g = this.g;
    const sp = g.map.spawns[side];
    const team = this.teamOfSide(side);
    const members = g.actors.filter((a) => a.team === team);
    const n = members.length;
    members.forEach((a, i) => {
      const t = n > 1 ? i / (n - 1) : 0.5;
      a.pos.x = sp.min.x + 2 + (sp.max.x - sp.min.x - 4) * t;
      a.pos.z = sp.min.z + 1 + Math.random() * (sp.max.z - sp.min.z - 2);
      a.pos.y = 0;
      a.vel.x = a.vel.y = a.vel.z = 0;
      a.yaw = sp.yaw;
      a.pitch = 0;
      if (a.brain) a.brain.reset();
    });
  }

  siteAt(pos) {
    for (const [k, s] of Object.entries(this.g.map.sites)) if (inRect(pos, s)) return k;
    return null;
  }

  attackersAlive() { return this.g.actors.filter((a) => a.alive && this.sideOf(a.team) === 'atk').length; }
  defendersAlive() { return this.g.actors.filter((a) => a.alive && this.sideOf(a.team) === 'def').length; }

  update() {
    const g = this.g, now = g.now;
    switch (this.phase) {
      case 'buy':
        if (now >= this.phaseEnd) {
          this.phase = 'live';
          this.phaseEnd = now + RULES.roundTime;
          g.onLive();
        }
        break;
      case 'live': {
        this._corePickup();
        if (this.attackersAlive() === 0) this.endRound(this.teamOfSide('def'), '공격팀 전멸');
        else if (this.defendersAlive() === 0) this.endRound(this.teamOfSide('atk'), '수비팀 전멸');
        else if (now >= this.phaseEnd) this.endRound(this.teamOfSide('def'), '시간 종료');
        break;
      }
      case 'planted': {
        const c = this.core;
        if (this.defendersAlive() === 0) { this.endRound(this.teamOfSide('atk'), '수비팀 전멸'); break; }
        if (now >= c.nextBeep) {
          const p = (now - c.plantedAt) / RULES.coreTimer;
          c.nextBeep = now + Math.max(0.12, 1.1 * (1 - p));
          g.audio.beep(c.plantPos, g.listener(), 900 + p * 700);
        }
        if (now >= c.explodeAt) {
          c.exploded = true;
          g.explodeCore(c.plantPos);
          this.endRound(this.teamOfSide('atk'), '코어 폭발');
        }
        break;
      }
      case 'end':
        if (now >= this.phaseEnd) {
          const w = matchWinner(this.score, this.mode.winsToMatch);
          if (w >= 0) {
            this.phase = 'over';
            this.winner = w;
            g.endMatch(w);
          } else this.startRound();
        }
        break;
    }
  }

  _corePickup() {
    const c = this.core;
    if (!c.dropPos) return;
    for (const a of this.g.actors) {
      if (!a.alive || this.sideOf(a.team) !== 'atk') continue;
      if (dist2(a.pos, c.dropPos) < 1.3 && Math.abs(a.pos.y - c.dropPos.y) < 2) {
        a.hasCore = true;
        c.carrier = a;
        c.dropPos = null;
        if (a.human) this.g.message('코어 획득', '사이트 안에서 4 또는 F를 눌러 설치', '#ffd166', 2, a);
        return;
      }
    }
  }

  dropCore(actor, forward = false) {
    if (!actor.hasCore) return;
    actor.hasCore = false;
    const c = this.core;
    c.carrier = null;
    const p = { x: actor.pos.x, y: actor.pos.y, z: actor.pos.z };
    if (forward) {
      const fx = -Math.sin(actor.yaw), fz = -Math.cos(actor.yaw);
      const hit = this.g.world.raycast({ x: p.x, y: p.y + 0.5, z: p.z }, { x: fx, y: 0, z: fz }, 2.2, false);
      const d = hit ? Math.max(0, hit.t - 0.4) : 2;
      p.x += fx * d; p.z += fz * d;
    }
    c.dropPos = p;
    this.g.teamEvent(this.teamOfSide('atk'), 'coreDropped');
  }

  /** 매 프레임 호출. 진행 중이면 true */
  tryPlant(actor, dt) {
    if (this.phase !== 'live' || !actor.hasCore || !actor.alive || !actor.onGround) return false;
    const site = this.siteAt(actor.pos);
    if (!site) return false;
    actor.doingAction = true;
    actor.plantProgress += dt;
    if (actor.plantProgress >= RULES.plantTime) this._plant(actor, site);
    return true;
  }

  _plant(actor, site) {
    const g = this.g, c = this.core;
    actor.hasCore = false;
    actor.plantProgress = 0;
    c.carrier = null;
    c.planted = true;
    c.plantPos = { x: actor.pos.x, y: actor.pos.y, z: actor.pos.z };
    c.site = site;
    c.plantedAt = g.now;
    c.explodeAt = g.now + RULES.coreTimer;
    c.nextBeep = g.now + 1;
    this.phase = 'planted';
    actor.ult += ULT_POINTS.objective;
    for (const a of g.actors) if (this.sideOf(a.team) === 'atk') a.credits = Math.min(ECONOMY.max, a.credits + ECONOMY.plant);
    g.onPlant(actor, site);
  }

  tryDefuse(actor, dt) {
    const c = this.core;
    if (this.phase !== 'planted' || !actor.alive || this.sideOf(actor.team) !== 'def' || !actor.onGround) return false;
    if (dist2(actor.pos, c.plantPos) > 1.8 || Math.abs(actor.pos.y - c.plantPos.y) > 1.5) return false;
    actor.doingAction = true;
    actor.defuseProgress += dt;
    if (actor.defuseProgress >= RULES.defuseTime) {
      actor.ult += ULT_POINTS.objective;
      this.endRound(actor.team, '코어 해체');
    }
    return true;
  }

  /** 행동을 멈춘 액터의 설치/해체 진행 초기화 (해체는 절반 체크포인트 유지) */
  resetIdleProgress() {
    for (const a of this.g.actors) {
      if (a.doingAction) continue;
      a.plantProgress = 0;
      a.defuseProgress = a.defuseProgress >= RULES.defuseHalf ? RULES.defuseHalf : 0;
    }
  }

  endRound(winner, reason) {
    if (this.phase === 'end' || this.phase === 'over') return;
    const g = this.g;
    this.phase = 'end';
    this.phaseEnd = g.now + RULES.roundEndTime;
    this.score[winner]++;
    const loser = 1 - winner;
    this.lossStreak[winner] = 0;
    this.lossStreak[loser]++;
    for (const a of g.actors) {
      const add = a.team === winner ? ECONOMY.win : lossReward(this.lossStreak[loser]);
      a.credits = Math.min(ECONOMY.max, a.credits + add);
    }
    this.history.push({ winner, reason, winnerSide: this.sideOf(winner) });
    g.onRoundEnd(winner, reason);
  }
}
