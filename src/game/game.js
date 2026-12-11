// 클라이언트 게임: 입력 → (로컬 Sim | 서버) → 렌더/HUD/사운드.
// - 싱글플레이: 브라우저 안에서 Sim을 직접 돌린다 (서버와 같은 코드 경로: 입력 명령 → Sim).
// - 온라인: 서버 권위. 내 캐릭터는 클라이언트 예측 + 서버 보정(reconciliation),
//   다른 캐릭터는 스냅샷 보간(100ms 지연), 사격 판정은 서버가 지연 보상으로 처리.
import { World } from '../../shared/world.js';
import { MAPS } from '../../shared/maps.js';
import { WEAPONS } from '../../shared/weapons.js';
import { RULES } from '../../shared/config.js';
import { DEG, clamp, dirFromYawPitch, dist2, inRect, rayAABB, spreadDir, wrapAngle, yawPitchTo } from '../../shared/math.js';
import { Actor } from './actor.js';
import { WeaponInstance } from './weapon.js';
import { Match } from './match.js';
import { BotBrain } from './bot.js';
import { Sim } from './sim.js';
import { View } from '../render/view.js';
import { Input } from '../input.js';

const INTERP_DELAY = 0.1; // 다른 플레이어 보간 지연 (초)

function lerpAngle(a, b, t) { return a + wrapAngle(b - a) * t; }

export class Game {
  /**
   * opts.online === false: 싱글 (opts.mode/matchMode/agentId/difficulty/startSide)
   * opts.online === true : net(NetClient), start(서버 start 메시지)
   */
  constructor({ opts, settings, audio, hud, root, net }) {
    this.opts = opts;
    this.settings = settings;
    this.audio = audio;
    this.hud = hud;
    this.online = !!opts.online;
    this.net = net || null;
    this.paused = false;
    this.running = false;
    this.over = false;
    this.spectate = null;
    this.specAlly = null;
    this.seq = 0;
    this.clock = 0;
    this.lastCam = { x: 0, y: 1.6, z: 0, yaw: 0, pitch: 0, vfov: 70, actor: null };

    if (this.online) this._initOnline(opts.start);
    else this._initLocal();

    this.view = new View(root, settings);
    this.view.buildWorld(this.world);
    this.input = new Input(this.view.canvas);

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

  // ---------------- 초기화 ----------------
  _initLocal() {
    const o = this.opts;
    this.sim = new Sim({
      mode: o.mode, matchMode: o.matchMode, difficulty: o.difficulty, startSide: o.startSide,
      settings: { flashSelf: this.settings.flashSelf },
      humans: [{ key: 'me', name: '나', team: 0, agentId: o.agentId }],
    });
    this.player = this.sim.humanByKey.get('me');
    this.player.isPlayer = true;
    if (o.autoplay) { // 테스트: 플레이어도 봇이 조종
      this.player.human = false;
      this.player.brain = new BotBrain(this.player, this.sim, o.difficulty);
    }
    this.world = this.sim.world;
    this.map = this.sim.map;
    this.actors = this.sim.actors;
    this.match = this.sim.match;
    this.abilities = this.sim.abilities;
    this.rangeStats = this.sim.rangeStats;
  }

  _initOnline(start) {
    this.map = MAPS[start.map || 'harbor'];
    this.world = new World(this.map);
    this.match = new Match(this, start.matchMode || 'quick', 'atk');
    this.abilities = { entities: [] };
    this.rangeStats = null;
    this.actors = start.actors.map((s) => {
      const a = new Actor({ name: s.n, team: s.tm, agentId: s.g });
      a.id = s.i;
      a.interp = [];
      return a;
    });
    this.byId = new Map(this.actors.map((a) => [a.id, a]));
    this.player = this.byId.get(start.you);
    this.player.isPlayer = true;
    this.player.human = true;
    this.entMap = new Map();
    this.smokeMap = new Map();
    this.pending = [];
    this.outbox = [];
    this.lastFlush = 0;
    this.timeOffset = null;
    this.latestServerT = 0;
    this.renderT = 0;
    this.smooth = { x: 0, y: 0, z: 0 };
    this.lastLocalSwitch = -9;
    this.lastLocalScope = -9;
    this.lastRound = -1;
    this.net.onMessage = (msg) => this._onNetMessage(msg);
  }

  get now() { return this.sim ? this.sim.now : this.clock; }

  start() {
    this.running = true;
    this.hud.reset();
    this.hud.show(true);
    if (this.sim) {
      this.sim.start();
      this._handleEvents(this.sim.drainEvents());
    }
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._loop);
  }

  destroy() {
    this.running = false;
    cancelAnimationFrame(this._raf);
    if (this.net) this.net.onMessage = null;
    this.input.unlock();
    this.input.dispose();
    this.view.canvas.removeEventListener('click', this._mouseClickHandler);
    window.removeEventListener('beforeunload', this._beforeUnload);
    this.view.dispose();
    this.hud.show(false);
    this.hud.reset();
  }

  setPaused(v) {
    this.paused = v; // 온라인은 메뉴만 띄우고 서버 시뮬레이션은 계속 진행
    document.getElementById('pause').classList.toggle('hidden', !v);
    if (!v) this.input.lock();
  }

  _loop = (t) => {
    if (!this.running) return;
    const raw = Math.max(0, (t - this._last) / 1000);
    const dt = Math.min(0.05, raw);
    this._last = t;
    if (this.online) {
      // 서버 시계와 맞추려면 실제 경과 시간을 그대로 써야 한다 (프레임 드랍 시에도)
      this.clock += Math.min(raw, 1);
      this._control(Math.min(raw, 0.1));
      this._flush();
      this._interpolate(dt);
    } else if (!this.paused) {
      this._control(dt);
      this.sim.step(dt);
      this._handleEvents(this.sim.drainEvents());
    }
    this._footsteps(dt);
    this.render(dt);
    this.input.endFrame();
    this._raf = requestAnimationFrame(this._loop);
  };

  // ---------------- 메시지 ----------------
  message(title, sub, color, dur) { this.hud.message(title, sub, color, dur); }
  toast(text) { this.hud.toast(text); }
  listener() { return { pos: { x: this.lastCam.x, y: this.lastCam.y, z: this.lastCam.z }, yaw: this.lastCam.yaw }; }
  actorById(id) { return this.online ? this.byId.get(id) || null : this.sim.actorById(id); }

  /** Sim/서버 이벤트 → 렌더·사운드·HUD */
  _handleEvents(events) {
    const me = this.player;
    const lis = this.listener();
    for (const e of events) {
      if (e.to != null && e.to !== me.id) continue;
      if (e.team != null && e.team !== me.team) continue;
      switch (e.k) {
        case 'tracer': {
          if (this.online && e.by === me.id) break; // 내 사격은 이미 예측으로 그림
          const va = this.lastCam.actor;
          const from = va && e.by === va.id && va.alive && va === me ? this._fpMuzzle(va) : e.a;
          this.view.tracer(from, e.b, e.c, e.d);
          break;
        }
        case 'impact': this.view.impact(e.p, e.ax, e.s); break;
        case 'puff': this.view.puff(e.p, e.c, e.sz, e.d); break;
        case 'ring': this.view.ring(e.p, e.r, e.c, e.d); break;
        case 'flash': this.view.flashBurst(e.p); break;
        case 'explosion': this.view.explosion(e.p, e.r); break;
        case 'snd':
          if (e.n === 'shot') {
            if (e.by === me.id) {
              if (this.online) break;
              this.view.kick({ category: e.cat });
              this.audio.shot({ category: e.cat }, e.p, lis, true);
            } else this.audio.shot({ category: e.cat }, e.p, lis, false);
          } else if (e.n === 'ability') this.audio.ability(e.id);
          else if (e.n === 'round') this.audio.ui('round');
          else if (this.audio[e.n]) this.audio[e.n](e.p, lis, e.f);
          break;
        case 'msg': this.hud.message(e.title, e.sub, e.color, e.dur); break;
        case 'toast': this.hud.toast(e.text); break;
        case 'hit':
          this.hud.hitmarker(e.head, e.kill);
          if (!e.kill) this.audio.hitmarker(e.head);
          break;
        case 'hurt':
          this.audio.hurt();
          if (e.from) {
            const yp = yawPitchTo(me.pos, e.from);
            this.hud.damageIndicator(-wrapAngle(yp.yaw - me.yaw));
          }
          break;
        case 'kill': {
          const killer = e.killer != null ? this.actorById(e.killer) : null;
          const victim = this.actorById(e.victim);
          if (!victim) break;
          this.hud.killfeed(killer, victim, e.w, e.hs, me.team);
          if (killer === me && victim !== me) this.audio.killConfirm();
          if (victim === me) {
            this.toggleBuy(false);
            if (killer && killer !== me) this.spectate = { target: killer, until: this.now + 3 };
            this.message('사망', killer ? `${killer.name} — ${e.w}` : e.w, '#ff6b6b', 2);
          }
          if (this.online) { victim.alive = false; victim.deathTime = this.clock; }
          break;
        }
        case 'round':
          this.spectate = null;
          this.specAlly = null;
          break;
        case 'live': this.toggleBuy(false); break;
        case 'matchEnd':
          if (this.over) break;
          this.over = true;
          this.input.unlock();
          this.toggleBuy(false);
          setTimeout(() => {
            if (this.onMatchEnd) this.onMatchEnd({ win: e.winner === me.team, score: [e.score[me.team], e.score[1 - me.team]], actors: this.actors, online: this.online });
          }, 1500);
          break;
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

  canBuy(actor) {
    if (!this.match) return true;
    return this.match.phase === 'buy' && actor.alive && inRect(actor.pos, this.map.spawns[this.match.sideOf(actor.team)], 2);
  }

  toggleBuy(v) {
    const open = v ?? !this.hud.buyOpen;
    if (open) {
      if (!this.canBuy(this.player)) {
        if (v === undefined) this.toast('구매는 구매 단계에 스폰 지역에서만 가능합니다');
        return;
      }
      this.hud.openBuy(this);
      this._buySig = this._buySignature();
      this.input.unlock();
    } else if (this.hud.buyOpen) {
      this.hud.closeBuy();
      if (this.running && !this.over) this.input.lock();
    }
  }

  buy(actor, id, fromUi = false) {
    if (this.online) { this.net.send({ t: 'buy', id }); if (fromUi) this.audio.ui('buy'); return true; }
    const ok = this.sim.buy(actor, id);
    if (fromUi) this.audio.ui(ok ? 'buy' : 'deny');
    return ok;
  }

  sell(actor, id) {
    if (this.online) { this.net.send({ t: 'sell', id }); this.audio.ui('buy'); return true; }
    const ok = this.sim.sell(actor, id);
    this.audio.ui(ok ? 'buy' : 'deny');
    return ok;
  }

  rebuy(actor) {
    if (this.online) this.net.send({ t: 'rebuy' });
    else { this.sim.rebuy(actor); this._handleEvents(this.sim.drainEvents()); }
    this.audio.ui('buy');
  }

  _buySignature() {
    const p = this.player;
    return [p.credits, p.armor, p.charges.Q, p.charges.C, ...['primary', 'secondary'].map((s) => p.weapons[s]?.def.id)].join('|');
  }

  /** 키 입력 → 입력 명령(cmd). 싱글은 Sim에, 온라인은 예측 적용 후 서버로 보낸다. */
  _control(dt) {
    const p = this.player, inp = this.input, now = this.now;
    this.hud.showScoreboard(inp.down('Tab'));
    if (!this.online && !p.human) return; // 자동 플레이
    const usable = (inp.locked || this.opts.test) && !this.hud.buyOpen && !this.paused;
    if (inp.locked && !this.hud.buyOpen) {
      const w = p.weapon();
      const zoom = p.scoped ? (w.def.zoom || 1) : 1;
      const sens = 0.0016 * this.settings.sens / zoom;
      p.yaw = wrapAngle(p.yaw - inp.dx * sens);
      p.pitch = clamp(p.pitch - inp.dy * sens, -1.5, 1.5);
    }
    if (!p.alive) {
      if (inp.click(0)) this._nextSpectate();
      return;
    }
    const cmd = {
      seq: ++this.seq, dt, f: 0, r: 0, yaw: p.yaw, pitch: p.pitch,
      jump: false, crouch: false, walk: false, action: false, fire: false, reload: false, scope: false, drop: false, slot: null, abil: null,
      vt: this.online ? this.renderT : null,
    };
    if (usable) {
      if (inp.down('KeyW')) cmd.f += 1;
      if (inp.down('KeyS')) cmd.f -= 1;
      if (inp.down('KeyD')) cmd.r += 1;
      if (inp.down('KeyA')) cmd.r -= 1;
      cmd.walk = inp.down('ShiftLeft') || inp.down('ShiftRight');
      cmd.crouch = inp.down('ControlLeft') || inp.down('KeyZ');
      cmd.jump = inp.down('Space');
      cmd.action = !!this.match && (inp.down('Digit4') || inp.down('KeyF'));
      if (this.match && (inp.hit('Digit4') || inp.hit('KeyF')) && !this._canDoAction(p)) {
        if (p.hasCore) this.toast('사이트(A/B) 안에서만 설치할 수 있습니다');
        else if (this.match.phase === 'planted') this.toast('코어 가까이에서 해체하세요');
      }
      cmd.drop = !!this.match && inp.hit('KeyG') && p.hasCore;
      if (inp.hit('Digit1')) cmd.slot = 'primary';
      if (inp.hit('Digit2')) cmd.slot = 'secondary';
      if (inp.hit('Digit3')) cmd.slot = 'melee';
      if (inp.wheel) {
        const order = ['primary', 'secondary', 'melee'].filter((s) => p.weapons[s]);
        const i = order.indexOf(p.slot);
        cmd.slot = order[(i + (inp.wheel > 0 ? 1 : order.length - 1)) % order.length];
      }
      for (const k of ['Q', 'E', 'C', 'X']) if (inp.hit('Key' + k)) cmd.abil = k;
      cmd.reload = inp.hit('KeyR');
      cmd.scope = inp.click(2);
      const w = p.weapon();
      const phaseOk = !this.match || (this.match.phase !== 'buy' && this.match.phase !== 'over');
      if (phaseOk && now >= p.switchUntil && !(cmd.action && this._canDoAction(p)) && !cmd.slot && inp.mouse(0) && (w.def.auto || inp.click(0))) {
        if (!w.def.melee && w.mag === 0) { if (inp.click(0)) cmd.reload = true; }
        else if (w.canFire(now)) cmd.fire = true;
      }
    }
    if (this.online) {
      this._predict(cmd, true);
      this.pending.push(cmd);
      if (this.pending.length > 240) this.pending.shift();
      this.outbox.push(cmd);
    } else {
      if (cmd.reload && p.weapon().mag < p.weapon().def.mag && p.weapon().reserve > 0 && !p.weapon().reloading) this.audio.reload();
      this.sim.queueInput(p, cmd);
    }
  }

  _canDoAction(p) {
    const m = this.match;
    if (!m) return false;
    if (m.phase === 'live' && p.hasCore) return !!m.siteAt(p.pos) && p.onGround;
    if (m.phase === 'planted' && m.sideOf(p.team) === 'def' && m.core.plantPos) {
      return dist2(p.pos, m.core.plantPos) <= 1.8 && Math.abs(p.pos.y - m.core.plantPos.y) <= 1.5;
    }
    return false;
  }

  _nextSpectate() {
    const allies = this.actors.filter((a) => a.team === this.player.team && a.alive && a !== this.player);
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
      this.specAlly = this.actors.find((a) => a.team === p.team && a.alive && a !== p) || null;
    }
    return this.specAlly || p;
  }

  _fpMuzzle(actor) {
    const d = dirFromYawPitch(actor.yaw, actor.pitch);
    const rx = Math.cos(actor.yaw), rz = -Math.sin(actor.yaw);
    const e = actor.eye();
    const side = this.settings.leftHand ? -1 : 1;
    return { x: e.x + d.x * 0.6 + rx * 0.13 * side, y: e.y + d.y * 0.6 - 0.11, z: e.z + d.z * 0.6 + rz * 0.13 * side };
  }

  // ---------------- 온라인: 예측 / 보정 / 보간 ----------------
  /** 서버와 같은 규칙으로 내 캐릭터를 미리 움직인다. first=false 는 보정 후 재시뮬레이션 (이동만) */
  _predict(cmd, first) {
    const p = this.player, now = this.clock;
    if (!p.alive) return;
    if (first) {
      if (cmd.slot && p.switchTo(cmd.slot, now)) this.lastLocalSwitch = now;
      const w0 = p.weapon();
      if (cmd.reload && w0.startReload(now, now < p.overdriveUntil ? 1.5 : 1)) this.audio.reload();
      if (cmd.scope && w0.def.zoom) { p.scoped = !p.scoped; this.lastLocalScope = now; }
    }
    const fx = -Math.sin(cmd.yaw), fz = -Math.cos(cmd.yaw), rx = Math.cos(cmd.yaw), rz = -Math.sin(cmd.yaw);
    let wx = fx * cmd.f + rx * cmd.r, wz = fz * cmd.f + rz * cmd.r;
    const wl = Math.hypot(wx, wz);
    if (wl > 0) { wx /= wl; wz /= wl; }
    p.walking = cmd.walk;
    p.crouch = cmd.crouch;
    if (cmd.action && this._canDoAction(p)) { wx = 0; wz = 0; p.crouch = true; }
    p.move(this.world, wx, wz, cmd.jump, cmd.dt, now);
    if (this.match.phase === 'buy') {
      const sp = this.map.spawns[this.match.sideOf(p.team)];
      p.pos.x = clamp(p.pos.x, sp.min.x - 1.5, sp.max.x + 1.5);
      p.pos.z = clamp(p.pos.z, sp.min.z - 1.5, sp.max.z + 1.5);
    }
    if (!first) return;
    const w = p.weapon();
    w.update(now, cmd.dt);
    if (cmd.fire) this._predictShot(p, w, now);
  }

  /** 내 사격의 즉시 피드백 (반동·총구 화염·트레이서·소리). 실제 판정은 서버. */
  _predictShot(p, w, now) {
    const d = w.def;
    const eye = p.eye();
    const spread = d.melee ? 0 : w.spreadFor(p, p.scoped);
    const base = dirFromYawPitch(p.yaw + w.recoilYaw * DEG, p.pitch + w.recoilPitch * DEG);
    w.onFire(now, now < p.overdriveUntil ? 1.25 : 1);
    this.view.kick(d);
    this.audio.shot(d, p.pos, this.listener(), true);
    if (d.melee) return;
    const muzzle = this._fpMuzzle(p);
    for (let i = 0; i < Math.min(4, d.pellets || 1); i++) {
      const dir = spreadDir(base, spread);
      const hit = this.world.raycast(eye, dir, d.range);
      let t = hit ? hit.t : d.range;
      for (const a of this.actors) {
        if (a === p || !a.alive || a.team === p.team) continue;
        for (const hb of a.hitboxes()) {
          const r = rayAABB(eye, dir, hb.min, hb.max, t);
          if (r && r.t >= 0) t = r.t;
        }
      }
      this.view.tracer(muzzle, { x: eye.x + dir.x * t, y: eye.y + dir.y * t, z: eye.z + dir.z * t }, p.team === 0 ? 0xffe08a : 0xffb08a, 0.05);
    }
    if (d.sniper) p.scoped = false;
    if (w.mag === 0 && w.reserve > 0) w.startReload(now);
  }

  _flush() {
    if (!this.outbox.length) return;
    const t = performance.now();
    if (t - this.lastFlush < 15 && this.outbox.length < 4) return;
    this.lastFlush = t;
    this.net.send({ t: 'in', c: this.outbox });
    this.outbox = [];
  }

  _onNetMessage(msg) {
    if (msg.t === 's') this._applySnapshot(msg);
  }

  _applySnapshot(s) {
    const c = this.clock;
    // 서버 시계 추정
    const sample = s.tm - c;
    if (this.timeOffset == null || Math.abs(sample - this.timeOffset) > 1) this.timeOffset = sample;
    else this.timeOffset += (sample - this.timeOffset) * 0.05;
    this.latestServerT = Math.max(this.latestServerT, s.tm);
    const R = (v) => c + (v || 0);

    // 매치
    const m = this.match;
    if (s.mt) {
      const mt = s.mt;
      m.phase = mt.ph; m.phaseEnd = R(mt.tl); m.score = mt.sc; m.round = mt.rd; m.sides = mt.sd;
      if (mt.mk && mt.mk !== m.modeKey && RULES.modes[mt.mk]) { m.modeKey = mt.mk; m.mode = RULES.modes[mt.mk]; }
      const co = mt.co;
      m.core.planted = co.pl; m.core.exploded = co.xp; m.core.site = co.st; m.core.plantPos = co.pp; m.core.dropPos = co.dp;
      m.core.explodeAt = R(co.ex); m.core.plantedAt = R(co.pa);
    }

    // 액터
    for (const sa of s.a) {
      let a = this.byId.get(sa.i);
      if (!a) {
        a = new Actor({ name: sa.n, team: sa.tm, agentId: sa.g });
        a.id = sa.i; a.interp = [];
        this.actors.push(a); this.byId.set(a.id, a);
      }
      a.name = sa.n;
      const alive = !!(sa.f & 1);
      if (a.alive && !alive && a !== this.player) a.deathTime = R(sa.dt);
      if (!alive && sa.dt != null) a.deathTime = R(sa.dt);
      a.alive = alive;
      a.revealedUntil = R(sa.rv);
      a.spotted[this.player.team] = R(sa.sp);
      a.kills = sa.k; a.deaths = sa.d;
      if (a.team === this.player.team) { a.credits = sa.cr; a.hasCore = !!(sa.f & 16); }
      if (a !== this.player) {
        a.scoped = !!(sa.f & 4);
        if (sa.pw !== undefined) a.weapons.primary = sa.pw ? (a.weapons.primary?.def.id === sa.pw ? a.weapons.primary : new WeaponInstance(WEAPONS[sa.pw])) : null;
        a.interp.push({ t: s.tm, x: sa.x, y: sa.y, z: sa.z, yw: sa.yw, pt: sa.pt, c: !!(sa.f & 2) });
        while (a.interp.length > 40) a.interp.shift();
      } else {
        this._reconcile(sa, s.me);
      }
    }

    // 설치물 / 연막
    const seen = new Set();
    for (const se of s.en) {
      seen.add(se.i);
      let e = this.entMap.get(se.i);
      if (!e) {
        e = { id: se.i, type: se.ty, team: se.tm, alive: true };
        if (se.ty === 'tripwire') { e.a = se.a; e.b = se.bb; e.y = se.y; }
        if (se.ty === 'barrier') {
          e.box = { min: se.bx.mn, max: se.bx.mx, mat: 'shield', alive: true, hp: se.bx.hp, maxHp: se.bx.mh, team: se.tm };
          this.world.dynamic.push(e.box);
        }
        this.entMap.set(se.i, e);
      }
      if (se.p) e.pos = se.p;
      if (se.ty === 'turret') { e.aimYaw = se.ay; e.base = se.b; }
      if (se.ty === 'zone') e.r = se.r;
      if (e.box) e.box.hp = se.bx.hp;
    }
    for (const [id, e] of this.entMap) {
      if (!seen.has(id)) { e.alive = false; if (e.box) e.box.alive = false; this.entMap.delete(id); }
    }
    this.abilities.entities = [...this.entMap.values()];
    this.world.dynamic = this.world.dynamic.filter((b) => b.alive);
    const seenS = new Set();
    for (const ss of s.sm) {
      seenS.add(ss.i);
      let sm = this.smokeMap.get(ss.i);
      if (!sm) { sm = { id: ss.i, r: ss.r, kind: ss.k, scale: 0, pos: ss.p }; this.smokeMap.set(ss.i, sm); }
      sm.pos = ss.p; sm.scale = ss.s;
    }
    for (const id of [...this.smokeMap.keys()]) if (!seenS.has(id)) this.smokeMap.delete(id);
    this.world.smokes = [...this.smokeMap.values()];

    if (s.ev && s.ev.length) this._handleEvents(s.ev);
  }

  /** 서버 상태로 내 캐릭터를 맞추고, 아직 확인 안 된 입력을 다시 적용 */
  _reconcile(sa, me) {
    const p = this.player, c = this.clock;
    const R = (v) => c + (v || 0);
    const alive = !!(sa.f & 1);
    const revived = alive && !p.alive;
    p.alive = alive;
    if (!me) return;
    p.hp = me.hp; p.armor = me.ar; p.credits = me.cr; p.ult = me.ul;
    p.charges = me.ch;
    p.cdReady = { Q: R(me.cd.Q), E: R(me.cd.E), C: R(me.cd.C) };
    if (me.bl > 0 && R(me.bl) > p.blindUntil + 0.05) { p.blindUntil = R(me.bl); p.blindDur = me.bd; }
    if (!me.bl) p.blindUntil = 0;
    p.overdriveUntil = R(me.od); p.slowUntil = R(me.sw); p.dashUntil = R(me.ds); p.dashDir = me.dd;
    p.plantProgress = me.pp; p.defuseProgress = me.dp; p.doingAction = !!me.da;
    p.armorBoughtId = me.ab; p.hasCore = !!me.hc;
    const newRound = this.match.round !== this.lastRound;
    this.lastRound = this.match.round;

    // 무기 (예측한 탄약은 최근 사격이 없을 때만 서버 값으로 덮어씀)
    for (const slot of ['primary', 'secondary', 'melee']) {
      const sw = me.ws[slot];
      if (!sw) { p.weapons[slot] = null; continue; }
      let w = p.weapons[slot];
      if (!w || w.def.id !== sw[0]) { w = new WeaponInstance(WEAPONS[sw[0]]); p.weapons[slot] = w; }
      const quiet = c - w.lastShot > 0.5;
      if (quiet || newRound) {
        w.mag = sw[1]; w.reserve = sw[2];
        if (sw[3] >= 0 && !w.reloading) { w.reloading = true; w.reloadStart = c; w.reloadEnd = c + sw[3]; }
        if (sw[3] < 0 && w.reloading && c - w.reloadStart > 0.3) w.reloading = false;
      }
    }
    if (!p.weapons[p.slot] || (c - this.lastLocalSwitch > 0.4 && p.slot !== me.sl)) p.slot = me.sl;
    if (c - this.lastLocalScope > 0.4) p.scoped = !!me.sc;

    // 위치 보정 + 재시뮬레이션
    const before = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
    p.pos = { x: sa.x, y: sa.y, z: sa.z };
    p.vel = { x: me.vx, y: me.vy, z: me.vz };
    p.onGround = !!me.og;
    if (!alive) { p.yaw = p.yaw; this.pending = []; return; }
    if (revived || newRound) { p.yaw = sa.yw; p.pitch = sa.pt; this.pending = this.pending.filter((x) => x.seq > me.ack); }
    this.pending = this.pending.filter((x) => x.seq > me.ack);
    for (const cmd of this.pending) this._predict(cmd, false);
    const ex = before.x - p.pos.x, ey = before.y - p.pos.y, ez = before.z - p.pos.z;
    if (!revived && !newRound && Math.hypot(ex, ey, ez) < 2) {
      this.smooth.x += ex; this.smooth.y += ey; this.smooth.z += ez;
    } else this.smooth = { x: 0, y: 0, z: 0 };
  }

  /** 다른 캐릭터: INTERP_DELAY 만큼 과거 시점으로 스냅샷 사이를 보간 */
  _interpolate(dt) {
    if (this.timeOffset == null) return;
    const est = this.clock + this.timeOffset;
    this.renderT = Math.min(est - INTERP_DELAY, this.latestServerT);
    const k = Math.exp(-dt * 12);
    this.smooth.x *= k; this.smooth.y *= k; this.smooth.z *= k;
    for (const a of this.actors) {
      if (a === this.player || !a.interp || !a.interp.length) continue;
      const buf = a.interp;
      let s0 = buf[0], s1 = buf[0];
      for (let i = buf.length - 1; i >= 0; i--) {
        if (buf[i].t <= this.renderT) { s0 = buf[i]; s1 = buf[Math.min(i + 1, buf.length - 1)]; break; }
      }
      const t = s1.t > s0.t ? clamp((this.renderT - s0.t) / (s1.t - s0.t), 0, 1) : 1;
      const nx = s0.x + (s1.x - s0.x) * t, ny = s0.y + (s1.y - s0.y) * t, nz = s0.z + (s1.z - s0.z) * t;
      if (dt > 0) {
        a.vel.x = (nx - a.pos.x) / dt; a.vel.z = (nz - a.pos.z) / dt;
        if (Math.hypot(a.vel.x, a.vel.z) > 25) a.vel.x = a.vel.z = 0; // 텔레포트(리스폰)
      }
      a.pos = { x: nx, y: ny, z: nz };
      a.onGround = Math.abs(s1.y - s0.y) < 0.01;
      a.yaw = lerpAngle(s0.yw, s1.yw, t);
      a.pitch = s0.pt + (s1.pt - s0.pt) * t;
      a.crouch = t < 0.5 ? s0.c : s1.c;
    }
  }

  // ---------------- 사운드 / 렌더 ----------------
  _footsteps(dt) {
    const lis = this.listener();
    for (const a of this.actors) {
      if (!a.alive || !a.onGround) continue;
      const sp = Math.hypot(a.vel.x, a.vel.z);
      if (sp < 3.6 || a.walking || a.crouch) { a.stepAcc = 0.2; continue; }
      a.stepAcc += dt;
      if (a.stepAcc < 0.34) continue;
      a.stepAcc = 0;
      if (a === this.player && a === this.lastCam.actor) this.audio.selfStep();
      else this.audio.step(a.pos, lis);
    }
  }

  render(dt) {
    const va = this.viewActor();
    const p = this.player;
    const e = va.eye();
    if (va === p && this.online) { e.x += this.smooth.x; e.y += this.smooth.y; e.z += this.smooth.z; }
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
    this.view.updateActors(this.actors, this.now, va, p.team);
    this.view.syncEntities(this.abilities.entities, this.world.smokes, this.now);
    this.view.updateCore(this.match?.core, this.now);
    this.view.render(cam, va, dt, this.now);
    this.hud.update(this, cam);
    if (this.online && this.hud.buyOpen) {
      const sig = this._buySignature();
      if (sig !== this._buySig) { this._buySig = sig; this.hud.renderBuy(this); }
    }
  }

  // ---------------- 테스트/디버그 ----------------
  advance(seconds, dt = 1 / 30) {
    if (!this.sim) return;
    const n = Math.ceil(seconds / dt);
    for (let i = 0; i < n && !this.over; i++) {
      this._control(dt);
      this.sim.step(dt);
      this._handleEvents(this.sim.drainEvents());
      this.input.endFrame();
    }
  }

  fire(actor) { if (this.sim) { this.sim.fire(actor); this._handleEvents(this.sim.drainEvents()); } }
}

export { RULES };
