// 서버 권위 룸 (기획서 13.2: 1 매치 = 1 룸 = 게임 루프 1개)
// 로비: 팀/요원 선택 → 방장이 시작 → 서버가 Sim(클라이언트와 같은 코드)을 돌리고
// 클라이언트에는 입력만 받는다. 매 틱 팀별 공개 상태 + 본인 상태 + 이벤트를 보낸다.
import { Sim, sanitizeCmd } from '../src/game/sim.js';
import { encodeTeamState, encodeMe, filterEvents } from '../src/game/netcodec.js';
import { AGENTS } from '../shared/agents.js';
import { RULES } from '../shared/config.js';

export const TICK_RATE = 30;
const MAX_PLAYERS = 10;
const MAX_CMDS_PER_SEC = 400; // 입력 폭주 방지 (정상: 프레임레이트 ≈ 60~240)
const RETURN_TO_LOBBY = 10; // 매치 종료 후 로비 복귀까지 (초)

export class Room {
  constructor(id) {
    this.id = id;
    this.clients = new Map(); // ws -> client
    this.nextId = 1;
    this.hostId = null;
    this.state = 'lobby'; // 'lobby' | 'match'
    this.sim = null;
    this.endAt = 0;
    this.settings = { matchMode: 'quick', difficulty: 'normal' };
  }

  get size() { return this.clients.size; }
  get full() { return this.clients.size >= MAX_PLAYERS; }

  _send(c, obj) { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(obj)); }
  _broadcast(obj) { const d = JSON.stringify(obj); for (const c of this.clients.values()) if (c.ws.readyState === 1) c.ws.send(d); }

  lobbyState() {
    return {
      t: 'lobby', room: this.id, host: this.hostId, state: this.state, settings: this.settings,
      players: [...this.clients.values()].map((c) => ({ id: c.id, name: c.name, team: c.team, agentId: c.agentId, inMatch: !!c.actor })),
    };
  }

  join(ws, name) {
    const id = this.nextId++;
    const t0 = [...this.clients.values()].filter((c) => c.team === 0).length;
    const t1 = this.clients.size - t0;
    const c = { id, key: `c${id}`, name, team: t0 <= t1 ? 0 : 1, agentId: 'volt', ws, actor: null, waiting: false, rate: { t: 0, n: 0 } };
    this.clients.set(ws, c);
    if (this.hostId == null) this.hostId = id;
    this._send(c, { t: 'welcome', id, room: this.id, tickRate: TICK_RATE });
    if (this.state === 'match') {
      c.waiting = true; // 다음 라운드 시작 시 봇 자리를 이어받는다
      this._send(c, { t: 'wait', reason: '진행 중인 매치 — 다음 라운드부터 봇 자리를 이어받습니다' });
    }
    this._broadcast(this.lobbyState());
    return c;
  }

  leave(ws) {
    const c = this.clients.get(ws);
    if (!c) return null;
    this.clients.delete(ws);
    if (c.actor && this.sim) {
      this.sim.makeBot(c.actor);
      this.sim.humanByKey.delete(c.key);
      this.sim.toast(c.actor.team, `${c.name} 님이 나갔습니다 — 봇이 대신합니다`);
    }
    if (this.hostId === c.id) this.hostId = this.clients.size ? this.clients.values().next().value.id : null;
    if (this.state === 'match' && ![...this.clients.values()].some((x) => x.actor)) this._toLobby();
    this._broadcast(this.lobbyState());
    return c;
  }

  onMessage(ws, msg) {
    const c = this.clients.get(ws);
    if (!c) return;
    switch (msg.t) {
      case 'lobby': {
        if (this.state !== 'lobby') return;
        if (msg.team === 0 || msg.team === 1) {
          const n = [...this.clients.values()].filter((x) => x.team === msg.team && x !== c).length;
          if (n < RULES.teamSize) c.team = msg.team;
        }
        if (typeof msg.agentId === 'string' && AGENTS[msg.agentId]) c.agentId = msg.agentId;
        if (typeof msg.name === 'string' && msg.name.trim()) c.name = msg.name.trim().slice(0, 16);
        this._broadcast(this.lobbyState());
        break;
      }
      case 'start': {
        if (c.id !== this.hostId || this.state !== 'lobby') return;
        if (['quick', 'full'].includes(msg.matchMode)) this.settings.matchMode = msg.matchMode;
        if (['easy', 'normal', 'hard'].includes(msg.difficulty)) this.settings.difficulty = msg.difficulty;
        this.startMatch();
        break;
      }
      case 'in': {
        if (!c.actor || !this.sim || !Array.isArray(msg.c)) return;
        const now = Date.now();
        if (now - c.rate.t > 1000) { c.rate.t = now; c.rate.n = 0; }
        for (const raw of msg.c.slice(0, 32)) {
          if (++c.rate.n > MAX_CMDS_PER_SEC) break;
          const cmd = sanitizeCmd(raw);
          if (cmd) this.sim.queueInput(c.actor, cmd);
        }
        break;
      }
      case 'buy': if (c.actor && this.sim && typeof msg.id === 'string') this.sim.buy(c.actor, msg.id); break;
      case 'sell': if (c.actor && this.sim && typeof msg.id === 'string') this.sim.sell(c.actor, msg.id); break;
      case 'rebuy': if (c.actor && this.sim) this.sim.rebuy(c.actor); break;
    }
  }

  startMatch() {
    const list = [...this.clients.values()];
    this.sim = new Sim({
      mode: 'match', matchMode: this.settings.matchMode, difficulty: this.settings.difficulty, startSide: 'atk',
      humans: list.map((c) => ({ key: c.key, name: c.name, team: c.team, agentId: c.agentId })),
    });
    for (const c of list) { c.actor = this.sim.humanByKey.get(c.key) || null; c.waiting = !c.actor; }
    this.state = 'match';
    this.endAt = 0;
    this.sim.start();
    for (const c of list) if (c.actor) this._sendStart(c);
    this._broadcast(this.lobbyState());
  }

  _sendStart(c) {
    this._send(c, {
      t: 'start', you: c.actor.id, map: 'harbor', matchMode: this.settings.matchMode,
      actors: this.sim.actors.map((a) => ({ i: a.id, n: a.name, tm: a.team, g: a.agentId })),
    });
  }

  /** 대기 중인 클라이언트가 봇 자리를 이어받는다 (라운드 시작 시점) */
  _admitWaiting() {
    for (const c of this.clients.values()) {
      if (!c.waiting) continue;
      const pick = (team) => this.sim.actors.find((a) => a.team === team && !a.human && !a.isTarget);
      const bot = pick(c.team) || pick(1 - c.team);
      if (!bot) continue;
      c.team = bot.team;
      this.sim.makeHuman(bot, c.key, c.name);
      c.actor = bot;
      c.waiting = false;
      this._sendStart(c);
      this.sim.toast(bot.team, `${c.name} 님이 합류했습니다`);
    }
  }

  _toLobby() {
    this.state = 'lobby';
    this.sim = null;
    for (const c of this.clients.values()) { c.actor = null; c.waiting = false; }
    this._broadcast(this.lobbyState());
  }

  step(dt) {
    if (this.state !== 'match' || !this.sim) return;
    const sim = this.sim;
    if (!sim.over) sim.step(dt);
    const events = sim.drainEvents();
    if (events.some((e) => e.k === 'round')) this._admitWaiting();
    if (sim.over && !this.endAt) this.endAt = Date.now() + RETURN_TO_LOBBY * 1000;

    const team = [encodeTeamState(sim, 0), encodeTeamState(sim, 1)];
    for (const c of this.clients.values()) {
      if (!c.actor || c.ws.readyState !== 1) continue;
      if (c.ws.bufferedAmount > 256 * 1024) continue; // 느린 연결: 밀린 스냅샷은 건너뜀
      const msg = { t: 's', ...team[c.actor.team], me: encodeMe(sim, c.actor), ev: filterEvents(events, c.actor) };
      c.ws.send(JSON.stringify(msg));
    }
    if (this.endAt && Date.now() >= this.endAt) this._toLobby();
  }
}
