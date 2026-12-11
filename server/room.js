// 서버 권위 룸: 클라이언트는 입력만 보내고, 서버가 공유 물리(shared/)로 시뮬레이션 후 스냅샷을 브로드캐스트.
// 기획서 13.2: 1 매치 = 1 룸 = 서버 프로세스 내 게임 루프 1개, 틱레이트 20~32.
import { World } from '../shared/world.js';
import { HARBOR } from '../shared/maps.js';
import { Actor } from '../src/game/actor.js';
import { clamp } from '../shared/math.js';

export const TICK_RATE = 30;
const MAX_PLAYERS = 10;

export class Room {
  constructor(id) {
    this.id = id;
    this.world = new World(HARBOR);
    this.players = new Map(); // ws -> { id, name, actor, input, ack }
    this.time = 0;
    this.tick = 0;
    this.nextId = 1;
  }

  get size() { return this.players.size; }
  get full() { return this.players.size >= MAX_PLAYERS; }

  join(ws, name) {
    const id = this.nextId++;
    const team = this.players.size % 2;
    const actor = new Actor({ name, team });
    const sp = HARBOR.spawns[team === 0 ? 'atk' : 'def'];
    actor.pos = { x: sp.min.x + Math.random() * (sp.max.x - sp.min.x), y: 0, z: sp.min.z + Math.random() * (sp.max.z - sp.min.z) };
    actor.yaw = sp.yaw;
    const p = { id, name, actor, input: { f: 0, r: 0, jump: false, crouch: false, walk: false, yaw: actor.yaw, pitch: 0 }, ack: 0 };
    this.players.set(ws, p);
    return p;
  }

  leave(ws) {
    const p = this.players.get(ws);
    this.players.delete(ws);
    return p;
  }

  /** 입력 검증: 값 범위를 강제해 조작된 입력을 무력화 (클라이언트 신뢰 금지) */
  onInput(ws, msg) {
    const p = this.players.get(ws);
    if (!p) return;
    const seq = Number(msg.seq) || 0;
    if (seq <= p.ack) return; // 오래된 입력은 버림 (최신 상태 우선)
    p.ack = seq;
    p.input = {
      f: clamp(Math.round(Number(msg.f) || 0), -1, 1),
      r: clamp(Math.round(Number(msg.r) || 0), -1, 1),
      jump: !!msg.jump,
      crouch: !!msg.crouch,
      walk: !!msg.walk,
      yaw: Number.isFinite(msg.yaw) ? msg.yaw : p.input.yaw,
      pitch: clamp(Number(msg.pitch) || 0, -1.5, 1.5),
    };
  }

  step(dt) {
    this.time += dt;
    this.tick++;
    for (const p of this.players.values()) {
      const a = p.actor, inp = p.input;
      a.yaw = inp.yaw;
      a.pitch = inp.pitch;
      a.crouch = inp.crouch;
      a.walking = inp.walk;
      const fx = -Math.sin(a.yaw), fz = -Math.cos(a.yaw), rx = Math.cos(a.yaw), rz = -Math.sin(a.yaw);
      let wx = fx * inp.f + rx * inp.r, wz = fz * inp.f + rz * inp.r;
      const l = Math.hypot(wx, wz);
      if (l > 0) { wx /= l; wz /= l; }
      a.move(this.world, wx, wz, inp.jump, dt, this.time);
    }
  }

  snapshot() {
    const players = [];
    for (const p of this.players.values()) {
      const a = p.actor;
      players.push({
        id: p.id, n: p.name, tm: a.team, ack: p.ack,
        x: +a.pos.x.toFixed(3), y: +a.pos.y.toFixed(3), z: +a.pos.z.toFixed(3),
        yaw: +a.yaw.toFixed(3), pitch: +a.pitch.toFixed(3), c: a.crouch ? 1 : 0,
      });
    }
    return { t: 'snap', tick: this.tick, time: +this.time.toFixed(3), players };
  }
}
