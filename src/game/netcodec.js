// 서버 → 클라이언트 스냅샷 인코딩. 시간 값은 모두 "서버 현재 시각 기준 상대값(초)"으로 보낸다.
// 숨김 정보: 상대 팀의 크레딧·주무기·코어 소지자는 보내지 않는다.

const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const P = (p) => (p ? { x: r2(p.x), y: r2(p.y), z: r2(p.z) } : null);

function rel(t, now) {
  const d = t - now;
  return d > 0 ? r2(d) : 0;
}

/** 팀 관점 공개 상태 (같은 팀 클라이언트들이 공유) */
export function encodeTeamState(sim, team) {
  const now = sim.now;
  const m = sim.match;
  const actors = sim.actors.map((a) => {
    const ally = a.team === team;
    const o = {
      i: a.id, n: a.name, g: a.agentId, tm: a.team,
      x: r3(a.pos.x), y: r3(a.pos.y), z: r3(a.pos.z), yw: r3(a.yaw), pt: r3(a.pitch),
      f: (a.alive ? 1 : 0) | (a.crouch ? 2 : 0) | (a.scoped ? 4 : 0) | (a.human ? 8 : 0) | (ally && a.hasCore ? 16 : 0),
      w: a.weapon().def.id, k: a.kills, d: a.deaths,
    };
    const rv = rel(a.revealedUntil, now); if (rv) o.rv = rv;
    const sp = rel(a.spotted[team], now); if (sp) o.sp = sp;
    if (!a.alive) o.dt = r2(a.deathTime - now);
    if (ally) { o.cr = a.credits; o.pw = a.weapons.primary ? a.weapons.primary.def.id : null; }
    return o;
  });
  let mt = null;
  if (m) {
    const c = m.core;
    mt = {
      ph: m.phase, tl: rel(m.phaseEnd, now), sc: m.score, rd: m.round, sd: m.sides, mk: m.modeKey,
      co: {
        pl: c.planted, xp: c.exploded, st: c.site, pp: P(c.plantPos), dp: P(c.dropPos),
        ex: c.planted ? r2(c.explodeAt - now) : 0, pa: c.planted ? r2(c.plantedAt - now) : 0,
      },
    };
  }
  const en = sim.abilities.entities.map((e) => {
    const o = { i: e.id, ty: e.type, tm: e.team };
    if (e.pos) o.p = P(e.pos);
    if (e.type === 'turret') { o.ay = r3(e.aimYaw); o.b = r2(e.base); }
    if (e.type === 'tripwire') { o.a = P(e.a); o.bb = P(e.b); o.y = r2(e.y); }
    if (e.type === 'barrier') o.bx = { mn: P(e.box.min), mx: P(e.box.max), hp: Math.max(0, Math.round(e.box.hp)), mh: e.box.maxHp };
    if (e.type === 'zone') o.r = e.r;
    return o;
  });
  const sm = sim.world.smokes.map((s) => ({ i: s.id, p: P(s.pos), r: s.r, s: r2(s.scale), k: s.kind }));
  return { tm: r3(now), a: actors, mt, en, sm };
}

/** 본인만 받는 비공개 상태 (예측 보정용 위치·속도 포함) */
export function encodeMe(sim, a) {
  const now = sim.now;
  const ws = {};
  for (const slot of ['primary', 'secondary', 'melee']) {
    const w = a.weapons[slot];
    ws[slot] = w ? [w.def.id, w.mag, w.reserve, w.reloading ? r2(Math.max(0, w.reloadEnd - (a.net?.pc ?? now))) : -1] : null;
  }
  return {
    id: a.id, ack: a.net ? a.net.ack : 0,
    vx: r3(a.vel.x), vy: r3(a.vel.y), vz: r3(a.vel.z), og: a.onGround ? 1 : 0,
    hp: Math.round(a.hp * 10) / 10, ar: Math.round(a.armor * 10) / 10, cr: a.credits, sl: a.slot, sc: a.scoped ? 1 : 0, ws,
    ch: a.charges, cd: { Q: rel(a.cdReady.Q, now), E: rel(a.cdReady.E, now), C: rel(a.cdReady.C, now) }, ul: a.ult,
    bl: rel(a.blindUntil, now), bd: a.blindDur, od: rel(a.overdriveUntil, now), sw: rel(a.slowUntil, now),
    ds: rel(a.dashUntil, now), dd: a.dashDir, pp: r2(a.plantProgress), dp: r2(a.defuseProgress), da: a.doingAction ? 1 : 0,
    ab: a.armorBoughtId || null, abr: a.armorBoughtRound, hc: a.hasCore ? 1 : 0, hl: a.healPool > 0 ? 1 : 0,
  };
}

/** 이 클라이언트가 받아야 하는 이벤트만 거르기 */
export function filterEvents(events, viewer) {
  return events.filter((e) => (e.to == null || e.to === viewer.id) && (e.team == null || e.team === viewer.team));
}
