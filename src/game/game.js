// 게임 오케스트레이터: 시뮬레이션 루프, 플레이어 입력, 사격 판정, 데미지, 구매, 렌더 연결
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
import { View } from '../render/view.js';
import { Input } from '../input.js';

const shuffle = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };

export class Game {
  constructor({ opts, settings, audio, hud, root, onExit }) {
    this.opts = opts;
    this.settings = settings;
    this.audio = audio;
    this.hud = hud;
    this.onExit = onExit;
    this.mode = opts.mode; // 'match' | 'range'
    this.map = MAPS[this.mode === 'range' ? 'range' : 'harbor'];
    this.world = new World(this.map);
    this.nav = this.mode === 'match' ? new NavGrid(this.world, 2) : null;
    this.view = new View(root, settings);
    this.view.buildWorld(this.world);
    this.input = new Input(this.view.canvas);
    this.abilities = new AbilitySystem(this);
    this.now = 0;
    this.actors = [];
    this.intel = [null, null];
    this.teamPlan = [{}, {}];
    this.paused = false;
    this.running = false;
    this.spectate = null;
    this.specAlly = null;
    this.spotTimer = 0;
    this.rangeStats = { shots: 0, hits: 0, heads: 0, kills: 0 };
    this.lastCam = { x: 0, y: 1.6, z: 0, yaw: 0, pitch: 0, vfov: 70, actor: null };
    this.match = null;

    this._setupActors();
    if (this.mode === 'match') this.match = new Match(this, opts.matchMode || 'quick', opts.startSide || 'atk');

    this.input.onKey = (code) => this._onKey(code);
    this.input.onLockChange = (locked) => {
      if (locked && this.paused) { this.paused = false; document.getElementById('pause').classList.add('hidden'); }
      if (!locked && this.running && !this.hud.buyOpen && !this.over && !opts.test) this.setPaused(true);
    };
    this._mouseClickHandler = () => {
      this.audio.init();
      if (this.running && !this.input.locked && !this.hud.buyOpen && !this.over) this.input.lock();
    };
    this.view.canvas.addEventListener('click', this._mouseClickHandler);
    this._beforeUnload = (e) => { if (this.running && !this.over) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', this._beforeUnload);
  }

  // ---------------- 셋업 ----------------
  _setupActors() {
    const names = shuffle([...BOT_NAMES]);
    const agentIds = AGENT_LIST.map((a) => a.id);
    this.player = new Actor({ name: '나', team: 0, isPlayer: true, agentId: this.opts.agentId || 'volt' });
    this.actors.push(this.player);
    if (this.mode === 'range') {
      const sp = this.map.spawns.player;
      this.player.pos = { x: sp.x, y: 0, z: sp.z };
      this.player.yaw = sp.yaw;
      this.player.credits = 99999;
      this.player.ult = 99;
      this.map.targets.forEach((t, i) => {
        const a = new Actor({ name: `표적 ${i + 1}`, team: 1, agentId: agentIds[i % agentIds.length], isTarget: true });
        a.pos = { x: t.x, y: 0, z: t.z };
        a.home = t;
        a.yaw = Math.PI;
        this.actors.push(a);
      });
      return;
    }
    if (this.opts.autoplay) this.player.brain = new BotBrain(this.player, this, this.opts.difficulty);
    for (let i = 0; i < RULES.teamSize - 1; i++) {
      const a = new Actor({ name: names.pop(), team: 0, agentId: agentIds[Math.floor(Math.random() * agentIds.length)] });
      a.brain = new BotBrain(a, this, this.opts.difficulty);
      this.actors.push(a);
    }
    for (let i = 0; i < RULES.teamSize; i++) {
      const a = new Actor({ name: names.pop(), team: 1, agentId: agentIds[Math.floor(Math.random() * agentIds.length)] });
      a.brain = new BotBrain(a, this, this.opts.difficulty);
      this.actors.push(a);
    }
  }

  start() {
    this.running = true;
    this.hud.reset();
    this.hud.show(true);
    if (this.match) this.match.start();
    else this.message('사격 연습장', 'B: 무기 선택 · 표적은 쓰러지면 다시 일어납니다', '#ffd166', 3);
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._loop);
  }

  destroy() {
    this.running = false;
    cancelAnimationFrame(this._raf);
    this.input.unlock();
    this.input.dispose();
    this.view.canvas.removeEventListener('click', this._mouseClickHandler);
    window.removeEventListener('beforeunload', this._beforeUnload);
    this.view.dispose();
    this.hud.show(false);
    this.hud.reset();
  }

  setPaused(v) {
    this.paused = v;
    document.getElementById('pause').classList.toggle('hidden', !v);
    if (!v) this.input.lock();
  }

  _loop = (t) => {
    if (!this.running) return;
    const dt = Math.max(0, Math.min(0.05, (t - this._last) / 1000));
    this._last = t;
    if (!this.paused) this.step(dt);
    this.render(dt);
    this.input.endFrame();
    this._raf = requestAnimationFrame(this._loop);
  };

  // ---------------- 이벤트/메시지 ----------------
  message(title, sub, color, dur) { this.hud.message(title, sub, color, dur); }
  toast(text) { this.hud.toast(text); }
  teamMessage(team, title, sub) { if (team === 0) this.toast(`${title} — ${sub}`); }
  teamEvent(team, kind) {
    if (kind === 'coreDropped' && team === 0) this.toast('코어가 떨어졌습니다!');
  }

  listener() { return { pos: { x: this.lastCam.x, y: this.lastCam.y, z: this.lastCam.z }, yaw: this.lastCam.yaw }; }

  spot(enemy, byTeam, now, dur = 0.6) {
    if (byTeam === 0) enemy.spottedUntil = Math.max(enemy.spottedUntil, now + dur);
    this.intel[byTeam] = { pos: { x: enemy.pos.x, y: enemy.pos.y, z: enemy.pos.z }, time: now };
  }

  nearestAttackerToCore() {
    const c = this.match.core;
    if (!c.dropPos) return null;
    let best = null, bd = Infinity;
    for (const a of this.actors) {
      if (!a.alive || a.isPlayer || this.match.sideOf(a.team) !== 'atk') continue;
      const d = dist2(a.pos, c.dropPos);
      if (d < bd) { bd = d; best = a; }
    }
    return best;
  }

  onRoundStart({ halfSwap, otSwap }) {
    this.abilities.clear();
    this.spectate = null;
    this.specAlly = null;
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
    const side = m.sideOf(0) === 'atk' ? '공격' : '수비';
    if (halfSwap) this.message('진영 교체', `이제 ${side} 진영입니다 · 크레딧 초기화`, '#ffd166', 3);
    else if (otSwap) this.message(`연장전 · 라운드 ${m.round}`, `${side} · 크레딧 ${ECONOMY.overtime}`, '#ffd166', 3);
    else this.message(`라운드 ${m.round}`, `${side} · 구매 단계 (B)`, '#ffffff', 2.5);
    if (this.player.hasCore) setTimeout(() => this.toast('코어를 가지고 있습니다 — 사이트에서 4/F로 설치'), 2600);
    this.audio.ui('round');
  }

  onLive() {
    this.toggleBuy(false);
    this.message('라운드 시작', '', '#ffffff', 1.2);
  }

  onPlant(actor, site) {
    const atkIsUs = this.match.sideOf(0) === 'atk';
    this.message(`코어 설치됨 — ${site}`, atkIsUs ? '45초 동안 코어를 지키세요' : '코어를 해체하세요!', atkIsUs ? '#ffd166' : '#ff6b6b', 2.5);
  }

  onRoundEnd(winner, reason) {
    const won = winner === 0;
    this.message(won ? '라운드 승리' : '라운드 패배', reason, won ? '#5cf28a' : '#ff6b6b', 3);
    this.audio.ui('round');
    const p = this.player;
    p.lastLoadout = {
      primary: p.weapons.primary?.def.id || null,
      secondary: p.weapons.secondary?.def.id || 'pistol',
      armor: p.armor > 25 ? 'armorHeavy' : p.armor > 0 ? 'armorLight' : null,
    };
  }

  endMatch(winner) {
    this.over = true;
    this.input.unlock();
    this.toggleBuy(false);
    const m = this.match;
    setTimeout(() => {
      if (this.onMatchEnd) this.onMatchEnd({ win: winner === 0, score: m.score, history: m.history, player: this.player, actors: this.actors });
    }, 1500);
  }

  explodeCore(pos) {
    this.view.explosion(pos, RULES.explosionRadius);
    this.audio.explosion(pos, this.listener());
    for (const a of this.actors) {
      if (!a.alive) continue;
      const d = dist3(a.pos, pos);
      if (d < RULES.explosionRadius) {
        const dmg = d < RULES.explosionRadius * 0.6 ? 999 : 100 * (1 - d / RULES.explosionRadius) * 2;
        this.damage(a, dmg, null, 'body', { name: '코어 폭발' }, true);
      }
    }
  }

  // ---------------- 입력 ----------------
  _onKey(code) {
    this.audio.init();
    if (!this.running || this.over) return;
    if (code === 'KeyB') this.toggleBuy();
    else if (code === 'Escape' && this.hud.buyOpen) this.toggleBuy(false);
  }

  toggleBuy(v) {
    const open = v ?? !this.hud.buyOpen;
    if (open) {
      if (this.match && !(this.match.phase === 'buy' && inRect(this.player.pos, this.map.spawns[this.match.sideOf(0)], 2))) {
        if (v === undefined) this.toast('구매는 구매 단계에 스폰 지역에서만 가능합니다');
        return;
      }
      if (!this.player.alive) return;
      this.hud.openBuy(this);
      this.input.unlock();
    } else if (this.hud.buyOpen) {
      this.hud.closeBuy();
      if (this.running && !this.over) this.input.lock();
    }
  }

  updatePlayer(dt) {
    const p = this.player, inp = this.input, now = this.now;
    const locked = inp.locked || this.opts.test;
    // 시점
    if (inp.locked && !this.hud.buyOpen) {
      const w = p.weapon();
      const zoom = p.scoped ? (w.def.zoom || 1) : 1;
      const sens = 0.0016 * this.settings.sens / zoom;
      p.yaw = wrapAngle(p.yaw - inp.dx * sens);
      p.pitch = clamp(p.pitch - inp.dy * sens, -1.5, 1.5);
    }
    this.hud.showScoreboard(inp.down('Tab'));
    if (p.brain) return; // 자동 플레이(테스트)
    if (!p.alive) {
      if (inp.click(0)) this._nextSpectate();
      return;
    }
    const usable = locked && !this.hud.buyOpen;

    // 이동
    let f = 0, r = 0;
    if (inp.down('KeyW')) f += 1;
    if (inp.down('KeyS')) f -= 1;
    if (inp.down('KeyD')) r += 1;
    if (inp.down('KeyA')) r -= 1;
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
    let wx = fx * f + rx * r, wz = fz * f + rz * r;
    const wl = Math.hypot(wx, wz);
    if (wl > 0) { wx /= wl; wz /= wl; }
    p.walking = inp.down('ShiftLeft') || inp.down('ShiftRight');
    p.crouch = inp.down('ControlLeft') || inp.down('KeyZ');

    // 코어 설치 / 해체 (4 또는 F 길게)
    if (this.match && (inp.down('Digit4') || inp.down('KeyF'))) {
      const doing = p.hasCore ? this.match.tryPlant(p, dt) : this.match.tryDefuse(p, dt);
      if (doing) { wx = 0; wz = 0; p.crouch = true; }
      else if (inp.hit('Digit4') || inp.hit('KeyF')) {
        if (p.hasCore) this.toast('사이트(A/B) 안에서만 설치할 수 있습니다');
        else if (this.match.phase === 'planted') this.toast('코어 가까이에서 해체하세요');
      }
    }
    if (this.match && inp.hit('KeyG') && p.hasCore) { this.match.dropCore(p, true); this.toast('코어를 버렸습니다'); }

    p.move(this.world, wx, wz, usable && inp.down('Space'), dt, now);

    // 무기 교체
    if (inp.hit('Digit1')) p.switchTo('primary', now);
    if (inp.hit('Digit2')) p.switchTo('secondary', now);
    if (inp.hit('Digit3')) p.switchTo('melee', now);
    if (inp.wheel) {
      const order = ['primary', 'secondary', 'melee'].filter((s) => p.weapons[s]);
      const i = order.indexOf(p.slot);
      p.switchTo(order[(i + (inp.wheel > 0 ? 1 : order.length - 1)) % order.length], now);
    }

    // 스킬
    for (const k of ['Q', 'E', 'C', 'X']) {
      if (usable && inp.hit('Key' + k)) this.abilities.use(p, k, { x: wx, z: wz });
    }
    if (this.mode === 'range') { // 연습장: 스킬 무제한
      for (const k of ['Q', 'C']) { const ab = AGENTS[p.agentId].abilities[k]; if (ab.kind === 'buy') p.charges[k] = ab.max; }
      p.ult = 99;
    }

    // 사격
    const w = p.weapon();
    if (inp.hit('KeyR') && w.startReload(now, now < p.overdriveUntil ? 1.5 : 1)) this.audio.reload();
    if (usable && inp.click(2) && w.def.zoom) p.scoped = !p.scoped;
    if (w.reloading) p.scoped = false;
    const canShoot = usable && (!this.match || (this.match.phase !== 'buy' && this.match.phase !== 'over')) && now >= p.switchUntil && !p.doingAction;
    if (canShoot && inp.mouse(0) && (w.def.auto || inp.click(0))) {
      if (!w.def.melee && w.mag === 0) { if (inp.click(0) && w.startReload(now)) this.audio.reload(); }
      else if (w.canFire(now)) this.fire(p);
    }
  }

  _nextSpectate() {
    const allies = this.actors.filter((a) => a.team === 0 && a.alive && !a.isPlayer);
    if (!allies.length) return;
    const i = allies.indexOf(this.specAlly);
    this.specAlly = allies[(i + 1) % allies.length];
    this.spectate = null;
  }

  viewActor() {
    const p = this.player;
    if (p.alive) return p;
    const sp = this.spectate;
    if (sp && sp.target && this.now < sp.until) return sp.target;
    if (!this.specAlly || !this.specAlly.alive) {
      this.specAlly = this.actors.find((a) => a.team === 0 && a.alive && !a.isPlayer) || null;
    }
    return this.specAlly || p;
  }

  // ---------------- 사격 / 판정 ----------------
  muzzleOf(actor) {
    const d = dirFromYawPitch(actor.yaw, actor.pitch);
    const rx = Math.cos(actor.yaw), rz = -Math.sin(actor.yaw);
    const e = actor.eye();
    if (actor === this.lastCam.actor && actor.alive) {
      const side = this.settings.leftHand ? -1 : 1;
      return { x: e.x + d.x * 0.6 + rx * 0.13 * side, y: e.y + d.y * 0.6 - 0.11, z: e.z + d.z * 0.6 + rz * 0.13 * side };
    }
    return { x: e.x + d.x * 0.55 + rx * 0.24, y: e.y - 0.3 + d.y * 0.55, z: e.z + d.z * 0.55 + rz * 0.24 };
  }

  fire(actor) {
    const w = actor.weapon(), d = w.def, now = this.now;
    const rateMult = now < actor.overdriveUntil ? 1.25 : 1;
    const eye = actor.eye();
    if (d.melee) {
      const dir = dirFromYawPitch(actor.yaw, actor.pitch);
      w.onFire(now, rateMult);
      this.traceShot(actor, eye, dir, d, d.range);
      this.audio.shot(d, actor.pos, this.listener(), actor.isPlayer);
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
      if (i < 4) this.view.tracer(muzzle, res.end, actor.team === 0 ? 0xffe08a : 0xffb08a, 0.05);
    }
    this.audio.shot(d, actor.pos, this.listener(), actor.isPlayer);
    if (actor.isPlayer) {
      this.view.kick(d);
      if (this.mode === 'range') {
        this.rangeStats.shots++;
        if (anyHit) { this.rangeStats.hits++; if (head) this.rangeStats.heads++; }
      }
    } else if (actor.team === 1 && dist3(actor.pos, this.player.pos) < 45) {
      actor.spottedUntil = Math.max(actor.spottedUntil, now + 0.6); // 총소리로 미니맵 노출
    }
    if (d.sniper && actor.isPlayer) actor.scoped = false; // 볼트액션: 발사 후 스코프 해제
    if (!d.melee && w.mag === 0 && w.reserve > 0) w.startReload(now, now < actor.overdriveUntil ? 1.5 : 1);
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
      // 레이와 캐릭터 중심 거리로 빠른 제외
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
    if (victim.isPlayer) {
      this.audio.hurt();
      if (src) {
        const yp = yawPitchTo(victim.pos, src);
        this.hud.damageIndicator(-wrapAngle(yp.yaw - victim.yaw));
      }
    }
    const killed = victim.hp <= 0;
    if (credited && credited.isPlayer && attacker !== victim) {
      this.hud.hitmarker(part === 'head', killed);
      if (!killed) this.audio.hitmarker(part === 'head');
    }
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
      if (killer.isPlayer) this.audio.killConfirm();
    }
    if (this.match) {
      victim.ult += ULT_POINTS.death;
      if (victim.hasCore) this.match.dropCore(victim);
    }
    const wname = attacker?.isTurret ? '자동 터렛' : def?.name || '?';
    this.hud.killfeed(killer, victim, wname, headshot, 0);
    if (victim.isPlayer) {
      this.toggleBuy(false);
      if (killer && killer !== victim && killer.alive !== undefined) this.spectate = { target: killer, until: now + 3 };
      this.message('사망', killer ? `${killer.name} — ${wname}` : wname, '#ff6b6b', 2);
    }
    if (victim.isTarget) {
      this.rangeStats.kills++;
      victim.respawnAt = now + 1.5;
    }
  }

  // ---------------- 구매 ----------------
  _canBuy(actor) {
    if (!this.match) return true;
    return this.match.phase === 'buy' && actor.alive && inRect(actor.pos, this.map.spawns[this.match.sideOf(actor.team)], 2);
  }

  buy(actor, id, fromUi = false) {
    if (!this._canBuy(actor)) return false;
    const round = this.match ? this.match.round : 0;
    const free = !this.match;
    const ok = (() => {
      const d = WEAPONS[id];
      if (d) {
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
    })();
    if (fromUi) this.audio.ui(ok ? 'buy' : 'deny');
    return ok;
  }

  sell(actor, id) {
    if (!this._canBuy(actor) || !this.match) return false;
    const round = this.match.round;
    const d = WEAPONS[id];
    let ok = false;
    if (d) {
      const cur = actor.weapons[d.slot];
      if (cur && cur.def.id === id && cur.boughtRound === round) {
        actor.credits += d.price;
        actor.weapons[d.slot] = cur.prev || (d.slot === 'secondary' ? new WeaponInstance(WEAPONS.pistol) : null);
        actor.slot = actor.bestSlot();
        ok = true;
      }
    } else if (ARMOR[id] && actor.armorBoughtRound === round && actor.armorBoughtId === id) {
      actor.credits += ARMOR[id].price;
      actor.armor = actor.armorPrev;
      actor.armorBoughtRound = -1;
      ok = true;
    } else if (id === 'abQ' || id === 'abC') {
      const k = id[2];
      if (actor.abilityBought[k] > 0) {
        actor.credits += AGENTS[actor.agentId].abilities[k].price;
        actor.charges[k]--;
        actor.abilityBought[k]--;
        ok = true;
      }
    }
    this.audio.ui(ok ? 'buy' : 'deny');
    return ok;
  }

  rebuy(actor) {
    const lo = actor.lastLoadout;
    if (!lo) { this.toast('이전 라운드 구성이 없습니다'); return; }
    if (lo.primary && !actor.weapons.primary) this.buy(actor, lo.primary);
    if (lo.secondary && lo.secondary !== 'pistol' && actor.weapons.secondary?.def.id === 'pistol') this.buy(actor, lo.secondary);
    if (lo.armor) this.buy(actor, lo.armor);
    this.audio.ui('buy');
  }

  // ---------------- 시뮬레이션 ----------------
  step(dt) {
    this.now += dt;
    const now = this.now;
    for (const a of this.actors) a.doingAction = false;
    this.updatePlayer(dt);
    for (const a of this.actors) {
      if (a.brain && a.alive) a.brain.update(dt, now);
      if (a.isTarget) this._updateTarget(a, dt, now);
    }
    for (const a of this.actors) {
      a.weapon().update(now, dt);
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
    this._footsteps(dt);
    this.spotTimer -= dt;
    if (this.spotTimer <= 0) { this.spotTimer = 0.1; this._playerSpotting(now); }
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

  _separate() {
    const list = this.actors.filter((a) => a.alive);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d >= 0.6 || Math.abs(a.pos.y - b.pos.y) > 1.5) continue;
        const push = (0.6 - d) / 2, nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0;
        if (!a.isTarget) { a._stepAxis(this.world, 'x', -nx * push); a._stepAxis(this.world, 'z', -nz * push); }
        if (!b.isTarget) { b._stepAxis(this.world, 'x', nx * push); b._stepAxis(this.world, 'z', nz * push); }
      }
    }
  }

  _footsteps(dt) {
    const lis = this.listener();
    for (const a of this.actors) {
      if (!a.alive || !a.onGround) continue;
      const sp = Math.hypot(a.vel.x, a.vel.z);
      if (sp < 3.6 || a.walking || a.crouch) { a.stepAcc = 0.2; continue; }
      a.stepAcc += dt;
      if (a.stepAcc < 0.34) continue;
      a.stepAcc = 0;
      if (a.isPlayer && a === this.lastCam.actor) this.audio.selfStep();
      else this.audio.step(a.pos, lis);
    }
  }

  _playerSpotting(now) {
    const p = this.player;
    if (!p.alive) return;
    const eye = p.eye();
    for (const e of this.actors) {
      if (!e.alive || e.team === 0) continue;
      const yp = yawPitchTo(eye, e.chest());
      if (Math.abs(wrapAngle(yp.yaw - p.yaw)) > 0.9) continue;
      if (this.world.segmentClear(eye, e.head()) || this.world.segmentClear(eye, e.chest())) this.spot(e, 0, now);
    }
  }

  // ---------------- 렌더 ----------------
  render(dt) {
    const va = this.viewActor();
    const p = this.player;
    const e = va.eye();
    let yaw = va.yaw, pitch = va.pitch;
    if (va === p && p.alive) {
      const w = p.weapon();
      pitch += w.recoilPitch * DEG * 0.45;
      yaw += w.recoilYaw * DEG * 0.45;
    }
    if (!va.alive) e.y += 1.8;
    const aspect = window.innerWidth / window.innerHeight;
    let vfov = (2 * Math.atan(Math.tan((this.settings.fov * DEG) / 2) / aspect)) / DEG;
    if (va === p && p.scoped) {
      const z = p.weapon().def.zoom || 1;
      vfov = (2 * Math.atan(Math.tan((vfov * DEG) / 2) / z)) / DEG;
    }
    const cam = { x: e.x, y: e.y, z: e.z, yaw, pitch, vfov, actor: va, showViewmodel: va === p && p.alive };
    this.lastCam = cam;
    this.view.updateActors(this.actors, this.now, va, 0);
    this.view.syncEntities(this.abilities.entities, this.world.smokes, this.now);
    this.view.updateCore(this.match?.core, this.now);
    this.view.render(cam, va, dt, this.now);
    this.hud.update(this, cam);
  }

  // ---------------- 테스트/디버그 ----------------
  /** 시뮬레이션을 빠르게 진행 (헤드리스 테스트용) */
  advance(seconds, dt = 1 / 30) {
    const n = Math.ceil(seconds / dt);
    for (let i = 0; i < n && !this.over; i++) { this.step(dt); this.input.endFrame(); }
  }
}

