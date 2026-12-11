// 헤드리스 게임 시뮬레이션. 브라우저(싱글플레이)와 서버(온라인) 모두에서 같은 코드가 돈다.
// 렌더/사운드/UI는 직접 호출하지 않고 직렬화 가능한 이벤트(this.events)로만 내보낸다.
import { World, MATERIALS } from '../../shared/world.js';
import { NavGrid } from '../../shared/nav.js';
import { MAPS } from '../../shared/maps.js';
import { WEAPONS, damageAt } from '../../shared/weapons.js';
import { AGENTS, AGENT_LIST } from '../../shared/agents.js';
import { ARMOR, ECONOMY, RULES, ULT_POINTS, applyArmor } from '../../shared/config.js';
import { DEG, clamp, dirFromYawPitch, dist2, dist3, inRect, rayAABB, spreadDir, wrapAngle, yawPitchTo } from '../../shared/math.js';
import { Actor } from './actor.js';
import { WeaponInstance } from './weapon.js';
import { Match } from './match.js';
import { BotBrain, BOT_NAMES } from './bot.js';
import { AbilitySystem } from './abilities.js';

const shuffle = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
const v3 = (p) => ({ x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3) });

export const LAG_COMP_MAX = 0.3; // 지연 보상 최대 되감기 (초)
const SLOTS = new Set(['primary', 'secondary', 'melee']);
const ABIL = new Set(['Q', 'E', 'C', 'X']);

/** 클라이언트 입력 명령 정규화 (서버에서 신뢰할 수 없는 값을 걸러냄) */
export function sanitizeCmd(c) {
  if (!c || typeof c !== 'object') return null;
  const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
  return {
    seq: Math.floor(num(c.seq)),
    dt: clamp(num(c.dt), 0, 0.1),
    f: clamp(Math.round(num(c.f)), -1, 1),
    r: clamp(Math.round(num(c.r)), -1, 1),
    yaw: wrapAngle(num(c.yaw)),
    pitch: clamp(num(c.pitch), -1.5, 1.5),
    jump: !!c.jump, crouch: !!c.crouch, walk: !!c.walk, action: !!c.action,
    fire: !!c.fire, reload: !!c.reload, scope: !!c.scope, drop: !!c.drop,
    slot: SLOTS.has(c.slot) ? c.slot : null,
    abil: ABIL.has(c.abil) ? c.abil : null,
    vt: Number.isFinite(c.vt) ? c.vt : null,
  };
}

export class Sim {
  /**
   * @param opts.mode 'match' | 'range'
   * @param opts.humans [{ key, name, team, agentId }]
   * @param opts.startSide 팀 0의 시작 진영
   */
  constructor(opts) {
    this.opts = opts;
    this.mode = opts.mode;
    this.settings = opts.settings || {};
    this.map = MAPS[this.mode === 'range' ? 'range' : 'harbor'];
    this.world = new World(this.map);
    this.nav = this.mode === 'match' ? new NavGrid(this.world, 2) : null;
    this.abilities = new AbilitySystem(this);
    this.now = 0;
    this.actors = [];
    this.intel = [null, null];
    this.teamPlan = [{}, {}];
    this.events = [];
    this.history = [];
    this.rangeStats = { shots: 0, hits: 0, heads: 0, kills: 0 };
    this.over = false;
    this.match = null;
    this.humanByKey = new Map();

    // 이펙트/사운드 기록기 (어빌리티·매치 코드가 쓰는 인터페이스)
    const P = (p) => (p ? v3(p) : null);
    this.view = {
      tracer: (a, b, c, d) => this.emit({ k: 'tracer', a: P(a), b: P(b), c, d }),
      impact: (p, ax, s) => this.emit({ k: 'impact', p: P(p), ax, s }),
      puff: (p, c, sz, d) => this.emit({ k: 'puff', p: P(p), c, sz, d }),
      ring: (p, r, c, d) => this.emit({ k: 'ring', p: P(p), r, c, d }),
      flashBurst: (p) => this.emit({ k: 'flash', p: P(p) }),
      explosion: (p, r) => this.emit({ k: 'explosion', p: P(p), r }),
    };
    const snd = (n) => (p, _l, f) => this.emit({ k: 'snd', n, p: P(p), f });
    this.audio = {
      shot: (def, p) => this.emit({ k: 'snd', n: 'shot', cat: def.category, p: P(p) }),
      beep: snd('beep'), flashBang: snd('flashBang'), breakSound: snd('breakSound'), alarm: snd('alarm'), explosion: snd('explosion'),
    };

    this._setupActors(opts.humans || []);
    if (this.mode === 'match') this.match = new Match(this, opts.matchMode || 'quick', opts.startSide || 'atk');
  }

  listener() { return null; }
  emit(ev) { this.events.push(ev); }
  drainEvents() { const e = this.events; this.events = []; return e; }
  humans() { return this.actors.filter((a) => a.human); }
  actorById(id) { return this.actors.find((a) => a.id === id) || null; }

  // ---------------- 셋업 ----------------
  _setupActors(humans) {
    const names = shuffle([...BOT_NAMES]);
    const agentIds = AGENT_LIST.map((a) => a.id);
    const mk = (h) => {
      const a = new Actor({ name: h.name, team: h.team, agentId: AGENTS[h.agentId] ? h.agentId : 'volt' });
      a.human = true;
      a.inbox = [];
      a.net = { pc: 0, budget: 0.1, ack: 0, actionUntil: 0 };
      this.humanByKey.set(h.key, a);
      return a;
    };
    if (this.mode === 'range') {
      const sp = this.map.spawns.player;
      for (const h of humans) {
        const a = mk(h);
        a.pos = { x: sp.x, y: 0, z: sp.z };
        a.yaw = sp.yaw;
        a.credits = 99999;
        a.ult = 99;
        this.actors.push(a);
      }
      this.map.targets.forEach((t, i) => {
        const a = new Actor({ name: `표적 ${i + 1}`, team: 1, agentId: agentIds[i % agentIds.length], isTarget: true });
        a.pos = { x: t.x, y: 0, z: t.z };
        a.home = t;
        a.yaw = Math.PI;
        this.actors.push(a);
      });
      return;
    }
    for (let team = 0; team < 2; team++) {
      const hs = humans.filter((h) => h.team === team).slice(0, RULES.teamSize);
      for (const h of hs) this.actors.push(mk(h));
      for (let i = hs.length; i < RULES.teamSize; i++) {
        const a = new Actor({ name: names.pop() || `Bot${i}`, team, agentId: agentIds[Math.floor(Math.random() * agentIds.length)] });
        a.brain = new BotBrain(a, this, this.opts.difficulty);
        this.actors.push(a);
      }
    }
  }

  /** 사람 → 봇 (접속 종료 시) */
  makeBot(actor) {
    actor.human = false;
    actor.inbox = [];
    actor.brain = new BotBrain(actor, this, this.opts.difficulty);
    actor.brain.buy = () => {};
  }

  /** 봇 → 사람 (라운드 중간 합류) */
  makeHuman(actor, key, name) {
    actor.human = true;
    actor.brain = null;
    actor.name = name;
    actor.inbox = [];
    actor.net = { pc: this.now, budget: 0.1, ack: 0, actionUntil: 0 };
    this.humanByKey.set(key, actor);
  }

  start() {
    if (this.match) this.match.start();
    else this.message('사격 연습장', 'B: 무기 선택 · 표적은 쓰러지면 다시 일어납니다', '#ffd166', 3);
  }

  // ---------------- 메시지 ----------------
  /** target: Actor(개인) | 0/1(팀) | undefined(전체) */
  _scope(ev, target) {
    if (target == null) return ev;
    if (typeof target === 'number') ev.team = target;
    else ev.to = target.id;
    return ev;
  }
  message(title, sub = '', color = '#fff', dur = 2.2, target) { this.emit(this._scope({ k: 'msg', title, sub, color, dur }, target)); }
  toast(target, text) { this.emit(this._scope({ k: 'toast', text }, target)); }
  teamMessage(team, title, sub) { this.toast(team, `${title} — ${sub}`); }
  teamEvent(team, kind) { if (kind === 'coreDropped') this.toast(team, '코어가 떨어졌습니다!'); }

  spot(enemy, byTeam, now, dur = 0.6) {
    enemy.spotted[byTeam] = Math.max(enemy.spotted[byTeam], now + dur);
    this.intel[byTeam] = { pos: { x: enemy.pos.x, y: enemy.pos.y, z: enemy.pos.z }, time: now };
  }

  nearestAttackerToCore() {
    const c = this.match.core;
    if (!c.dropPos) return null;
    let best = null, bd = Infinity;
    for (const a of this.actors) {
      if (!a.alive || a.human || this.match.sideOf(a.team) !== 'atk') continue;
      const d = dist2(a.pos, c.dropPos);
      if (d < bd) { bd = d; best = a; }
    }
    return best;
  }

  // ---------------- 매치 콜백 ----------------
  onRoundStart({ halfSwap, otSwap }) {
    this.abilities.clear();
    this.intel = [null, null];
    const m = this.match;
    for (let team = 0; team < 2; team++) {
      if (m.sideOf(team) === 'atk') {
        this.teamPlan[team] = { site: Math.random() < 0.5 ? 'A' : 'B', executeAt: this.now + RULES.buyTime + 10 + Math.random() * 18 };
      } else {
        const ids = shuffle(this.actors.filter((a) => a.team === team).map((a) => a.id));
        const nA = Math.random() < 0.5 ? 2 : 3;
        const assign = new Map();
        ids.forEach((id, i) => assign.set(id, i < nA ? 'A' : 'B'));
        this.teamPlan[team] = { assign };
      }
    }
    for (const a of this.actors) if (a.brain) a.brain.buy();
    this.emit({ k: 'round', round: m.round });
    for (let team = 0; team < 2; team++) {
      const side = m.sideOf(team) === 'atk' ? '공격' : '수비';
      if (halfSwap) this.message('진영 교체', `이제 ${side} 진영입니다 · 크레딧 초기화`, '#ffd166', 3, team);
      else if (otSwap) this.message(`연장전 · 라운드 ${m.round}`, `${side} · 크레딧 ${ECONOMY.overtime}`, '#ffd166', 3, team);
      else this.message(`라운드 ${m.round}`, `${side} · 구매 단계 (B)`, '#ffffff', 2.5, team);
    }
    for (const a of this.actors) if (a.human && a.hasCore) this.toast(a, '코어를 가지고 있습니다 — 사이트에서 4/F로 설치');
    this.emit({ k: 'snd', n: 'round' });
  }

  onLive() {
    this.emit({ k: 'live' });
    this.message('라운드 시작', '', '#ffffff', 1.2);
  }

  onPlant(actor, site) {
    for (let team = 0; team < 2; team++) {
      const atk = this.match.sideOf(team) === 'atk';
      this.message(`코어 설치됨 — ${site}`, atk ? '45초 동안 코어를 지키세요' : '코어를 해체하세요!', atk ? '#ffd166' : '#ff6b6b', 2.5, team);
    }
  }

  onRoundEnd(winner, reason) {
    for (let team = 0; team < 2; team++) {
      const won = team === winner;
      this.message(won ? '라운드 승리' : '라운드 패배', reason, won ? '#5cf28a' : '#ff6b6b', 3, team);
    }
    this.emit({ k: 'snd', n: 'round' });
    for (const p of this.actors) {
      if (!p.human) continue;
      p.lastLoadout = {
        primary: p.weapons.primary?.def.id || null,
        secondary: p.weapons.secondary?.def.id || 'pistol',
        armor: p.armor > 25 ? 'armorHeavy' : p.armor > 0 ? 'armorLight' : null,
      };
    }
  }

  endMatch(winner) {
    this.over = true;
    this.emit({ k: 'matchEnd', winner, score: [...this.match.score] });
  }

  explodeCore(pos) {
    this.view.explosion(pos, RULES.explosionRadius);
    this.audio.explosion(pos);
    for (const a of this.actors) {
      if (!a.alive) continue;
      const d = dist3(a.pos, pos);
      if (d < RULES.explosionRadius) {
        const dmg = d < RULES.explosionRadius * 0.6 ? 999 : 100 * (1 - d / RULES.explosionRadius) * 2;
        this.damage(a, dmg, null, 'body', { name: '코어 폭발' }, true);
      }
    }
  }

  // ---------------- 사람 입력 처리 (서버 권위) ----------------
  queueInput(actor, cmd) {
    if (!actor || !actor.human) return;
    if (actor.inbox.length > 120) actor.inbox.shift();
    actor.inbox.push(cmd);
  }

  _processInput(a, cmd) {
    const st = a.net;
    if (cmd.seq <= st.ack) return;
    st.ack = cmd.seq;
    let dt = Math.min(cmd.dt, st.budget); // 스피드핵 방지: 실제 경과 시간 이상 이동 불가
    if (dt < 0) dt = 0;
    st.budget -= dt;
    st.pc = clamp(st.pc + dt, this.now - LAG_COMP_MAX, this.now + 0.05);
    const pc = st.pc;
    a.yaw = cmd.yaw;
    a.pitch = cmd.pitch;
    if (!a.alive) return;
    const m = this.match;

    if (cmd.slot) a.switchTo(cmd.slot, pc);
    const w0 = a.weapon();
    if (cmd.reload) w0.startReload(pc, pc < a.overdriveUntil ? 1.5 : 1);
    if (cmd.scope && w0.def.zoom) a.scoped = !a.scoped;
    if (cmd.drop && m && a.hasCore) { m.dropCore(a, true); this.toast(a, '코어를 버렸습니다'); }
    if (this.mode === 'range') {
      for (const k of ['Q', 'C']) { const ab = AGENTS[a.agentId].abilities[k]; if (ab.kind === 'buy') a.charges[k] = ab.max; }
      a.ult = 99;
    }

    // 이동
    const fx = -Math.sin(a.yaw), fz = -Math.cos(a.yaw), rx = Math.cos(a.yaw), rz = -Math.sin(a.yaw);
    let wx = fx * cmd.f + rx * cmd.r, wz = fz * cmd.f + rz * cmd.r;
    const wl = Math.hypot(wx, wz);
    if (wl > 0) { wx /= wl; wz /= wl; }
    if (cmd.abil) this.abilities.use(a, cmd.abil, { x: wx, z: wz });
    a.walking = cmd.walk;
    a.crouch = cmd.crouch;
    if (m && cmd.action) {
      const doing = a.hasCore ? m.tryPlant(a, dt) : m.tryDefuse(a, dt);
      if (doing) { wx = 0; wz = 0; a.crouch = true; st.actionUntil = this.now + 0.2; }
    }
    a.move(this.world, wx, wz, cmd.jump, dt, pc);

    const w = a.weapon();
    w.update(pc, dt);
    if (w.reloading) a.scoped = false;
    const canShoot = (!m || (m.phase !== 'buy' && m.phase !== 'over')) && pc >= a.switchUntil - 0.02 && !a.doingAction;
    if (cmd.fire && canShoot) {
      if (!w.def.melee && w.mag === 0) w.startReload(pc);
      else if (w.canFire(pc + 0.02)) this.fire(a, Math.max(pc, w.nextFire), cmd.vt);
    }
  }

  // ---------------- 사격 / 판정 ----------------
  muzzleOf(actor) {
    const d = dirFromYawPitch(actor.yaw, actor.pitch);
    const rx = Math.cos(actor.yaw), rz = -Math.sin(actor.yaw);
    const e = actor.eye();
    return { x: e.x + d.x * 0.55 + rx * 0.24, y: e.y - 0.3 + d.y * 0.55, z: e.z + d.z * 0.55 + rz * 0.24 };
  }

  /** 지연 보상: vt(클라이언트가 보던 서버 시각)로 다른 액터 위치를 되감는다 */
  _rewind(shooter, vt) {
    if (vt == null || !this.history.length) return null;
    const t = clamp(vt, this.now - LAG_COMP_MAX, this.now);
    if (this.now - t < 0.005) return null;
    let i = this.history.length - 1;
    while (i > 0 && this.history[i - 1].t > t) i--;
    const h1 = this.history[i], h0 = this.history[Math.max(0, i - 1)];
    const k = h1.t > h0.t ? clamp((t - h0.t) / (h1.t - h0.t), 0, 1) : 1;
    const saved = [];
    for (const a of this.actors) {
      if (a === shooter || !a.alive) continue;
      const s0 = h0.s.get(a.id), s1 = h1.s.get(a.id);
      if (!s0 || !s1) continue;
      saved.push([a, a.pos, a.crouch]);
      a.pos = { x: s0.x + (s1.x - s0.x) * k, y: s0.y + (s1.y - s0.y) * k, z: s0.z + (s1.z - s0.z) * k };
      a.crouch = k < 0.5 ? s0.c : s1.c;
    }
    return saved;
  }

  _restore(saved) {
    if (!saved) return;
    for (const [a, pos, c] of saved) { a.pos = pos; a.crouch = c; }
  }

  fire(actor, now = this.now, vt = null) {
    const w = actor.weapon(), d = w.def;
    const rateMult = now < actor.overdriveUntil ? 1.25 : 1;
    const eye = actor.eye();
    const saved = actor.human ? this._rewind(actor, vt) : null;
    try {
      if (d.melee) {
        w.onFire(now, rateMult);
        this.traceShot(actor, eye, dirFromYawPitch(actor.yaw, actor.pitch), d, d.range);
        this.emit({ k: 'snd', n: 'shot', cat: d.category, p: v3(actor.pos), by: actor.id });
        return;
      }
      const spread = w.spreadFor(actor, actor.scoped);
      const base = dirFromYawPitch(actor.yaw + w.recoilYaw * DEG, actor.pitch + w.recoilPitch * DEG);
      w.onFire(now, rateMult);
      const muzzle = this.muzzleOf(actor);
      let anyHit = false, head = false;
      for (let i = 0; i < (d.pellets || 1); i++) {
        const dir = spreadDir(base, spread);
        const res = this.traceShot(actor, eye, dir, d);
        if (res.hitActor) { anyHit = true; if (res.part === 'head') head = true; }
        if (i < 4) this.emit({ k: 'tracer', a: v3(muzzle), b: v3(res.end), c: actor.team === 0 ? 0xffe08a : 0xffb08a, d: 0.05, by: actor.id });
      }
      this.emit({ k: 'snd', n: 'shot', cat: d.category, p: v3(actor.pos), by: actor.id });
      if (this.mode === 'range' && (actor.human || actor.isPlayer)) {
        this.rangeStats.shots++;
        if (anyHit) { this.rangeStats.hits++; if (head) this.rangeStats.heads++; }
      }
      // 총소리: 45m 안의 적 팀 미니맵에 잠깐 노출
      const enemyTeam = 1 - actor.team;
      if (this.actors.some((o) => o.alive && o.team === enemyTeam && dist3(o.pos, actor.pos) < 45)) {
        actor.spotted[enemyTeam] = Math.max(actor.spotted[enemyTeam], this.now + 0.6);
      }
      if (d.sniper && actor.human) actor.scoped = false;
      if (w.mag === 0 && w.reserve > 0) w.startReload(now, now < actor.overdriveUntil ? 1.5 : 1);
    } finally {
      this._restore(saved);
    }
  }

  /** 히트스캔 판정: 벽 관통(재질별 비용) → 캐릭터 히트박스(머리/몸/다리) → 설치물 */
  traceShot(shooter, o, dir, def, maxRange) {
    const range = maxRange ?? def.range ?? 200;
    const hits = this.world.raycastAll(o, dir, range);
    let budget = def.pen || 0;
    let stopT = range, stopHit = null;
    const pens = [];
    for (const h of hits) {
      if (h.ground) { stopT = h.t; stopHit = h; break; }
      const thick = Math.max(0, Math.min(h.t1, range) - h.t);
      const cost = thick * (MATERIALS[h.box.mat]?.pen ?? 1.6);
      if (h.box.hp != null && h.box.team !== shooter.team) h.box.hp -= def.dmg.body;
      if (!def.melee && pens.length < 1 && cost <= budget) {
        budget -= cost;
        pens.push(h.t);
        this.view.impact({ x: o.x + dir.x * h.t, y: o.y + dir.y * h.t, z: o.z + dir.z * h.t }, h.axis, h.sign);
        continue;
      }
      stopT = h.t; stopHit = h;
      break;
    }
    let best = null;
    for (const a of this.actors) {
      if (a === shooter || !a.alive || a.team === shooter.team) continue;
      const px = a.pos.x - o.x, pz = a.pos.z - o.z, py = a.pos.y + 0.9 - o.y;
      const tp = px * dir.x + py * dir.y + pz * dir.z;
      if (tp < -1 || tp > stopT + 1) continue;
      const cx = o.x + dir.x * tp - a.pos.x, cy = o.y + dir.y * tp - a.pos.y - 0.9, cz = o.z + dir.z * tp - a.pos.z;
      if (cx * cx + cy * cy + cz * cz > 2.5) continue;
      for (const hb of a.hitboxes()) {
        const r = rayAABB(o, dir, hb.min, hb.max, stopT);
        if (r && r.t >= 0 && (!best || r.t < best.t)) best = { t: r.t, actor: a, part: hb.part };
      }
    }
    for (const e of this.abilities.enemyTargets(shooter.team)) {
      const hb = this.abilities.hitbox(e);
      const r = rayAABB(o, dir, hb.min, hb.max, stopT);
      if (r && r.t >= 0 && (!best || r.t < best.t)) best = { t: r.t, ent: e };
    }
    if (best) {
      let mult = 1;
      for (const pt of pens) if (pt < best.t) mult *= 0.5;
      const end = { x: o.x + dir.x * best.t, y: o.y + dir.y * best.t, z: o.z + dir.z * best.t };
      if (best.actor) {
        const dmg = damageAt(def, best.part, best.t) * mult;
        this.view.puff(end, best.part === 'head' ? 0xffffff : 0xff7a7a, best.part === 'head' ? 0.35 : 0.22, 0.15);
        this.damage(best.actor, dmg, shooter, best.part, def);
        return { end, hitActor: true, part: best.part };
      }
      this.abilities.damageEntity(best.ent, def.dmg.body * mult);
      return { end, hitEnt: true };
    }
    const end = { x: o.x + dir.x * stopT, y: o.y + dir.y * stopT, z: o.z + dir.z * stopT };
    if (stopHit) this.view.impact(end, stopHit.axis, stopHit.sign);
    return { end };
  }

  damage(victim, amount, attacker, part, def, ignoreArmor = false) {
    if (!victim.alive || amount <= 0) return;
    amount *= this.abilities.damageMult(victim);
    if (victim.armor > 0 && !ignoreArmor) {
      const r = applyArmor(victim.armor, amount);
      victim.armor = r.armor;
      amount = r.hpDamage;
    }
    victim.hp -= amount;
    const src = attacker?.pos;
    const credited = attacker ? (attacker.owner || attacker) : null;
    victim.lastDamage = { by: credited, time: this.now, from: src ? { x: src.x, y: src.y, z: src.z } : null };
    if (victim.human) this.emit({ k: 'hurt', to: victim.id, from: src ? v3(src) : null });
    const killed = victim.hp <= 0;
    if (credited && credited.human && attacker !== victim) this.emit({ k: 'hit', to: credited.id, head: part === 'head', kill: killed });
    if (killed) this.kill(victim, attacker, def, part === 'head');
  }

  kill(victim, attacker, def, headshot) {
    const now = this.now;
    victim.alive = false;
    victim.hp = 0;
    victim.deathTime = now;
    victim.deaths++;
    victim.scoped = false;
    const killer = attacker ? (attacker.owner || attacker) : null;
    victim.killer = killer;
    if (killer && killer !== victim && killer.team !== victim.team) {
      killer.kills++;
      killer.roundKills++;
      if (this.match) {
        killer.credits = Math.min(ECONOMY.max, killer.credits + ECONOMY.kill);
        killer.ult += ULT_POINTS.kill;
      }
      if (now < killer.overdriveUntil) killer.overdriveUntil += 3;
    }
    if (this.match) {
      victim.ult += ULT_POINTS.death;
      if (victim.hasCore) this.match.dropCore(victim);
    }
    const wname = attacker?.isTurret ? '자동 터렛' : def?.name || '?';
    this.emit({ k: 'kill', killer: killer && killer.id != null ? killer.id : null, victim: victim.id, w: wname, hs: !!headshot });
    if (victim.isTarget) {
      this.rangeStats.kills++;
      victim.respawnAt = now + 1.5;
    }
  }

  // ---------------- 구매 ----------------
  canBuy(actor) {
    if (!this.match) return true;
    return this.match.phase === 'buy' && actor.alive && inRect(actor.pos, this.map.spawns[this.match.sideOf(actor.team)], 2);
  }

  buy(actor, id) {
    if (!this.canBuy(actor)) return false;
    const round = this.match ? this.match.round : 0;
    const free = !this.match;
    const d = WEAPONS[id];
    if (d) {
      if (d.melee) return false;
      const cur = actor.weapons[d.slot];
      if (cur && cur.def.id === id) return false;
      const refund = cur && cur.boughtRound === round && !free ? cur.def.price : 0;
      const cost = free ? 0 : d.price;
      if (actor.credits + refund < cost) return false;
      actor.credits += refund - cost;
      const w = new WeaponInstance(d);
      w.boughtRound = round;
      w.prev = cur && cur.boughtRound === round ? cur.prev : cur;
      actor.weapons[d.slot] = w;
      if (d.slot === 'primary' || !actor.weapons.primary) { actor.slot = d.slot; actor.switchUntil = this.now + 0.3; }
      return true;
    }
    const ar = ARMOR[id];
    if (ar) {
      if (actor.armorBoughtRound === round && !free) {
        actor.credits += ARMOR[actor.armorBoughtId].price;
        actor.armor = actor.armorPrev;
        actor.armorBoughtRound = -1;
      }
      if (actor.armor >= ar.value) return false;
      const cost = free ? 0 : ar.price;
      if (actor.credits < cost) return false;
      actor.credits -= cost;
      actor.armorPrev = actor.armor;
      actor.armor = ar.value;
      actor.armorBoughtRound = round;
      actor.armorBoughtId = id;
      return true;
    }
    if (id === 'abQ' || id === 'abC') {
      const k = id[2];
      const ab = AGENTS[actor.agentId].abilities[k];
      if (ab.kind !== 'buy' || actor.charges[k] >= ab.max) return false;
      const cost = free ? 0 : ab.price;
      if (actor.credits < cost) return false;
      actor.credits -= cost;
      actor.charges[k]++;
      actor.abilityBought[k]++;
      return true;
    }
    return false;
  }

  sell(actor, id) {
    if (!this.canBuy(actor) || !this.match) return false;
    const round = this.match.round;
    const d = WEAPONS[id];
    if (d) {
      const cur = actor.weapons[d.slot];
      if (cur && cur.def.id === id && cur.boughtRound === round) {
        actor.credits += d.price;
        actor.weapons[d.slot] = cur.prev || (d.slot === 'secondary' ? new WeaponInstance(WEAPONS.pistol) : null);
        actor.slot = actor.bestSlot();
        return true;
      }
    } else if (ARMOR[id] && actor.armorBoughtRound === round && actor.armorBoughtId === id) {
      actor.credits += ARMOR[id].price;
      actor.armor = actor.armorPrev;
      actor.armorBoughtRound = -1;
      return true;
    } else if (id === 'abQ' || id === 'abC') {
      const k = id[2];
      if (actor.abilityBought[k] > 0) {
        actor.credits += AGENTS[actor.agentId].abilities[k].price;
        actor.charges[k]--;
        actor.abilityBought[k]--;
        return true;
      }
    }
    return false;
  }

  rebuy(actor) {
    const lo = actor.lastLoadout;
    if (!lo) { this.toast(actor, '이전 라운드 구성이 없습니다'); return false; }
    if (lo.primary && !actor.weapons.primary) this.buy(actor, lo.primary);
    if (lo.secondary && lo.secondary !== 'pistol' && actor.weapons.secondary?.def.id === 'pistol') this.buy(actor, lo.secondary);
    if (lo.armor) this.buy(actor, lo.armor);
    return true;
  }

  // ---------------- 시뮬레이션 ----------------
  step(dt) {
    this.now += dt;
    const now = this.now;
    for (const a of this.actors) a.doingAction = false;
    for (const a of this.actors) {
      if (!a.human) continue;
      a.net.budget = Math.min(0.3, a.net.budget + dt);
      if (a.net.pc < now - LAG_COMP_MAX) a.net.pc = now - LAG_COMP_MAX;
      const q = a.inbox;
      a.inbox = [];
      for (const cmd of q) this._processInput(a, cmd);
      if (now < a.net.actionUntil) a.doingAction = true; // 입력 지터로 설치/해체가 끊기지 않게
    }
    for (const a of this.actors) {
      if (a.brain && a.alive) a.brain.update(dt, now);
      if (a.isTarget) this._updateTarget(a, dt, now);
    }
    for (const a of this.actors) {
      if (!a.human) a.weapon().update(now, dt);
      if (a.healPool > 0 && a.alive) {
        const amt = Math.min(a.healPool, 15 * dt);
        a.hp = Math.min(100, a.hp + amt);
        a.healPool = a.hp >= 100 ? 0 : a.healPool - amt;
      }
    }
    this.abilities.update(dt, now);
    if (this.match) {
      this.match.update();
      this.match.resetIdleProgress();
      if (this.match.phase === 'buy') this._spawnBarrier();
    }
    this._separate();
    this._humanSpotting(now);
    this._record(now);
  }

  advance(seconds, dt = 1 / 30) {
    const n = Math.ceil(seconds / dt);
    for (let i = 0; i < n && !this.over; i++) this.step(dt);
  }

  _record(now) {
    const s = new Map();
    for (const a of this.actors) if (a.alive) s.set(a.id, { x: a.pos.x, y: a.pos.y, z: a.pos.z, c: a.crouch });
    this.history.push({ t: now, s });
    while (this.history.length > 2 && now - this.history[0].t > LAG_COMP_MAX + 0.1) this.history.shift();
  }

  _updateTarget(a, dt, now) {
    if (!a.alive) {
      if (now >= a.respawnAt) {
        a.alive = true; a.hp = 100; a.armor = 0;
        a.pos = { x: a.home.x, y: 0, z: a.home.z };
      }
      return;
    }
    if (a.home.strafe) {
      const x = a.home.x + Math.sin(now * 1.3 + a.id) * a.home.strafe;
      a.vel.x = (x - a.pos.x) / Math.max(dt, 1e-3);
      a.pos.x = x;
    }
    a.crouch = a.id % 3 === 0 && Math.sin(now * 0.7 + a.id) > 0.6;
  }

  _spawnBarrier() {
    for (const a of this.actors) {
      const sp = this.map.spawns[this.match.sideOf(a.team)];
      a.pos.x = clamp(a.pos.x, sp.min.x - 1.5, sp.max.x + 1.5);
      a.pos.z = clamp(a.pos.z, sp.min.z - 1.5, sp.max.z + 1.5);
    }
  }

  /** 겹친 캐릭터 밀어내기 (사람은 예측과 어긋나지 않도록 봇만 민다) */
  _separate() {
    const list = this.actors.filter((a) => a.alive);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d >= 0.6 || Math.abs(a.pos.y - b.pos.y) > 1.5) continue;
        const nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0;
        const ma = !a.isTarget && !a.human, mb = !b.isTarget && !b.human;
        if (!ma && !mb) continue;
        const push = (0.6 - d) / (ma && mb ? 2 : 1);
        if (ma) { a._stepAxis(this.world, 'x', -nx * push); a._stepAxis(this.world, 'z', -nz * push); }
        if (mb) { b._stepAxis(this.world, 'x', nx * push); b._stepAxis(this.world, 'z', nz * push); }
      }
    }
  }

  _humanSpotting(now) {
    if (this._spotT > now) return;
    this._spotT = now + 0.1;
    for (const p of this.actors) {
      if (!p.human || !p.alive) continue;
      const eye = p.eye();
      for (const e of this.actors) {
        if (!e.alive || e.team === p.team) continue;
        const yp = yawPitchTo(eye, e.chest());
        if (Math.abs(wrapAngle(yp.yaw - p.yaw)) > 0.9) continue;
        if (this.world.segmentClear(eye, e.head()) || this.world.segmentClear(eye, e.chest())) this.spot(e, p.team, now);
      }
    }
  }
}
