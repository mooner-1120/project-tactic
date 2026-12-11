import { PLAYER } from '../../shared/config.js';
import { clamp } from '../../shared/math.js';

/** 개별 총기 상태: 탄약, 재장전, 반동(스프레이 패턴), 탄퍼짐 */
export class WeaponInstance {
  constructor(def) {
    this.def = def;
    this.mag = def.mag;
    this.reserve = def.reserve;
    this.nextFire = 0;
    this.reloading = false;
    this.reloadEnd = 0;
    this.reloadStart = 0;
    this.spray = 0; // 연사 누적 (패턴 인덱스)
    this.lastShot = -99;
    this.recoilYaw = 0; // 도 단위
    this.recoilPitch = 0;
    this.boughtRound = -1;
  }

  canFire(now) {
    if (this.def.melee) return now >= this.nextFire;
    return !this.reloading && this.mag > 0 && now >= this.nextFire;
  }

  startReload(now, mult = 1) {
    const d = this.def;
    if (d.melee || this.reloading || this.mag >= d.mag || this.reserve <= 0) return false;
    this.reloading = true;
    this.reloadStart = now;
    this.reloadEnd = now + d.reload / mult;
    return true;
  }

  cancelReload() { this.reloading = false; }

  update(now, dt) {
    const d = this.def;
    if (this.reloading && now >= this.reloadEnd) {
      const take = Math.min(d.mag - this.mag, this.reserve);
      this.mag += take;
      this.reserve -= take;
      this.reloading = false;
    }
    const since = now - this.lastShot;
    if (since > Math.max(0.12, (1 / d.rate) * 1.15)) {
      const k = Math.exp(-dt * 9);
      this.recoilYaw *= k;
      this.recoilPitch *= k;
      this.spray = Math.max(0, this.spray - dt * d.rate * 1.5);
    }
  }

  /** 현재 탄퍼짐 (라디안) — 이동/점프/연사에 따라 증가 */
  spreadFor(actor, scoped) {
    const d = this.def;
    let s = d.sniper && !scoped ? d.unscopedSpread : d.spread;
    const hs = Math.hypot(actor.vel.x, actor.vel.z);
    const moveF = clamp((hs - PLAYER.accurateSpeed) / (PLAYER.runSpeed - PLAYER.accurateSpeed), 0, 1);
    s += moveF * d.moveSpread;
    if (!actor.onGround) s += d.airSpread;
    else if (actor.crouch) s *= 0.8;
    s += Math.min(this.spray * d.bloom, d.maxBloom);
    return s;
  }

  /** 발사 처리 후 반동 누적 */
  onFire(now, rateMult = 1) {
    const d = this.def;
    if (!d.melee) this.mag--;
    this.nextFire = now + 1 / (d.rate * rateMult);
    const p = d.pattern[Math.min(Math.floor(this.spray), d.pattern.length - 1)];
    this.recoilYaw = clamp(this.recoilYaw + p[0], -8, 8);
    this.recoilPitch = clamp(this.recoilPitch + p[1] * (0.9 + Math.random() * 0.2), 0, 14);
    this.spray += 1;
    this.lastShot = now;
  }
}
