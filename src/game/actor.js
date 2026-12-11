import { PLAYER } from '../../shared/config.js';
import { WEAPONS } from '../../shared/weapons.js';
import { WeaponInstance } from './weapon.js';

let NEXT_ID = 1;

/** 플레이어와 봇이 공유하는 전투원 */
export class Actor {
  constructor({ name, team, isPlayer = false, agentId = 'volt', isTarget = false }) {
    this.id = NEXT_ID++;
    this.name = name;
    this.team = team; // 0 = 플레이어 팀, 1 = 상대 팀
    this.isPlayer = isPlayer; // 이 클라이언트가 조종하는 액터 (렌더/HUD 관점)
    this.human = isPlayer; // 사람이 조종 (시뮬레이션 관점: 온라인에서는 여러 명)
    this.agentId = agentId;
    this.isTarget = isTarget; // 연습장 표적

    this.pos = { x: 0, y: 0, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = 0;
    this.pitch = 0;
    this.crouch = false;
    this.walking = false;
    this.onGround = true;

    this.hp = PLAYER.hp;
    this.armor = 0;
    this.alive = true;

    this.credits = 0;
    this.kills = 0;
    this.deaths = 0;
    this.roundKills = 0;

    this.weapons = { primary: null, secondary: new WeaponInstance(WEAPONS.pistol), melee: new WeaponInstance(WEAPONS.knife) };
    this.slot = 'secondary';
    this.switchUntil = 0;
    this.scoped = false;
    this.armorBoughtRound = -1;
    this.armorPrev = 0;
    this.lastLoadout = null;

    this.charges = { Q: 0, E: 0, C: 0 };
    this.cdReady = { Q: 0, E: 0, C: 0 };
    this.ult = 0;
    this.abilityBought = { Q: 0, C: 0 };

    this.blindUntil = 0;
    this.blindDur = 1;
    this.revealedUntil = 0;
    this.spotted = [0, 0]; // 팀별 미니맵 노출 만료 시각
    this.slowUntil = 0;
    this.dashUntil = 0;
    this.dashDir = null;
    this.overdriveUntil = 0;
    this.healPool = 0;

    this.hasCore = false;
    this.plantProgress = 0;
    this.defuseProgress = 0;
    this.doingAction = false;

    this.stepAcc = 0;
    this.deathTime = 0;
    this.killer = null;
    this.lastDamage = null; // { from:{x,z}, time }

    this.mesh = null;
    this.brain = null;
  }

  get height() { return this.crouch ? PLAYER.crouchHeight : PLAYER.height; }

  eye(out = {}) {
    out.x = this.pos.x;
    out.y = this.pos.y + (this.crouch ? PLAYER.crouchEye : PLAYER.eye);
    out.z = this.pos.z;
    return out;
  }

  chest() { return { x: this.pos.x, y: this.pos.y + this.height * 0.62, z: this.pos.z }; }
  head() { return { x: this.pos.x, y: this.pos.y + this.height - 0.16, z: this.pos.z }; }

  weapon() { return this.weapons[this.slot] || this.weapons.secondary; }

  speedMult(now) {
    let m = this.weapon().def.speedMult || 1;
    if (this.scoped) m *= 0.6;
    if (now < this.overdriveUntil) m *= 1.15;
    if (now < this.slowUntil) m *= 0.5;
    return m;
  }

  switchTo(slot, now) {
    if (!this.weapons[slot] || this.slot === slot) return false;
    this.weapon().cancelReload();
    this.slot = slot;
    this.scoped = false;
    this.switchUntil = now + 0.45;
    return true;
  }

  bestSlot() { return this.weapons.primary ? 'primary' : 'secondary'; }

  /** 이동 물리: 가감속 + 중력 + 축별 AABB 충돌 해결 + 계단 오르기 */
  move(world, wishX, wishZ, jump, dt, now) {
    if (!(dt > 0)) return;
    const P = PLAYER;
    let speed = this.crouch ? P.crouchSpeed : this.walking ? P.walkSpeed : P.runSpeed;
    speed *= this.speedMult(now);

    if (now < this.dashUntil && this.dashDir) {
      this.vel.x = this.dashDir.x * 19;
      this.vel.z = this.dashDir.z * 19;
    } else {
      const tx = wishX * speed, tz = wishZ * speed;
      const hasWish = wishX !== 0 || wishZ !== 0;
      if (this.onGround || hasWish) {
        const acc = this.onGround ? P.accel : P.airAccel;
        let dx = tx - this.vel.x, dz = tz - this.vel.z;
        const dl = Math.hypot(dx, dz), maxd = acc * dt;
        if (dl > maxd && dl > 1e-9) { dx *= maxd / dl; dz *= maxd / dl; }
        this.vel.x += dx;
        this.vel.z += dz;
      }
    }
    if (jump && this.onGround) {
      this.vel.y = P.jumpVel;
      this.onGround = false;
    }
    this.vel.y -= P.gravity * dt;

    this._stepAxis(world, 'x', this.vel.x * dt);
    this._stepAxis(world, 'z', this.vel.z * dt);

    // 수직
    const h = this.height, r = P.radius;
    this.pos.y += this.vel.y * dt;
    this.onGround = false;
    if (this.pos.y <= 0) { this.pos.y = 0; this.vel.y = 0; this.onGround = true; }
    world.forEachSolid((b) => {
      const p = this.pos;
      if (p.x - r < b.max.x && p.x + r > b.min.x && p.z - r < b.max.z && p.z + r > b.min.z &&
          p.y < b.max.y && p.y + h > b.min.y) {
        if (this.vel.y <= 0) { p.y = b.max.y; this.vel.y = 0; this.onGround = true; }
        else { p.y = b.min.y - h - 0.001; this.vel.y = 0; }
      }
    });
  }

  _stepAxis(world, ax, delta) {
    if (delta === 0) return;
    const p = this.pos, r = PLAYER.radius, h = this.height;
    p[ax] += delta;
    world.forEachSolid((b) => {
      if (!(p.x - r < b.max.x && p.x + r > b.min.x && p.z - r < b.max.z && p.z + r > b.min.z &&
            p.y < b.max.y && p.y + h > b.min.y)) return;
      const stepH = b.max.y - p.y;
      if (stepH > 0 && stepH <= PLAYER.stepHeight && this.onGround &&
          !world.overlapAny(p.x - r, b.max.y + 0.001, p.z - r, p.x + r, b.max.y + h, p.z + r)) {
        p.y = b.max.y;
        return;
      }
      if (delta > 0) p[ax] = b.min[ax] - r - 0.001;
      else p[ax] = b.max[ax] + r + 0.001;
      this.vel[ax] = 0;
    });
  }

  /** 부위별 히트박스 (머리/몸통/다리) */
  hitboxes() {
    const h = this.height, p = this.pos;
    const legTop = h * 0.45, headBot = h - 0.32;
    return [
      { part: 'head', min: { x: p.x - 0.16, y: p.y + headBot, z: p.z - 0.16 }, max: { x: p.x + 0.16, y: p.y + h, z: p.z + 0.16 } },
      { part: 'body', min: { x: p.x - 0.3, y: p.y + legTop, z: p.z - 0.3 }, max: { x: p.x + 0.3, y: p.y + headBot, z: p.z + 0.3 } },
      { part: 'leg', min: { x: p.x - 0.25, y: p.y, z: p.z - 0.25 }, max: { x: p.x + 0.25, y: p.y + legTop, z: p.z + 0.25 } },
    ];
  }
}
