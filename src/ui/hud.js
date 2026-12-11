// HUD / 구매창 / 스코어보드 / 미니맵 (기획서 10장)
import { AGENTS } from '../../shared/agents.js';
import { WEAPONS, BUY_CATEGORIES } from '../../shared/weapons.js';
import { ARMOR, RULES } from '../../shared/config.js';
import { clamp } from '../../shared/math.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export class Hud {
  constructor() {
    this.el = {};
    for (const id of ['hud', 'timer', 'round-info', 'score-ally', 'score-enemy', 'alive-ally', 'alive-enemy', 'killfeed', 'crosshair', 'hitmarker',
      'dmg-indicators', 'center-msg', 'toast', 'progress', 'credits', 'core-status', 'hp', 'armor', 'abilities', 'weapon-name', 'mag', 'reserve',
      'slots', 'spectate', 'range-stats', 'blind', 'smoke-overlay', 'scope', 'damage-flash', 'buy-menu', 'scoreboard', 'minimap', 'phase-hint', 'reload-hint']) {
      this.el[id] = $(id);
    }
    this.mm = this.el.minimap.getContext('2d');
    this.msgUntil = 0;
    this.toastUntil = 0;
    this.lastText = {};
    this.hitUntil = 0;
    this.dmgFlashUntil = 0;
  }

  _set(id, text) {
    if (this.lastText[id] === text) return;
    this.lastText[id] = text;
    this.el[id].textContent = text;
  }

  show(v) { this.el.hud.classList.toggle('hidden', !v); }

  reset() {
    this.el.killfeed.innerHTML = '';
    this.el['dmg-indicators'].innerHTML = '';
    this.lastText = {};
    this.el['center-msg'].style.opacity = 0;
    this.closeBuy();
    this.showScoreboard(false);
  }

  message(title, sub = '', color = '#fff', dur = 2.2) {
    const m = this.el['center-msg'];
    m.querySelector('.title').textContent = title;
    m.querySelector('.title').style.color = color;
    m.querySelector('.sub').textContent = sub;
    m.style.opacity = 1;
    this.msgUntil = performance.now() + dur * 1000;
  }

  toast(text) {
    this.el.toast.textContent = text;
    this.el.toast.style.opacity = 1;
    this.toastUntil = performance.now() + 1800;
  }

  killfeed(killer, victim, weaponName, headshot, playerTeam) {
    const row = document.createElement('div');
    row.className = 'kf';
    const cls = (a) => (a && a.team === playerTeam ? 'ally' : 'enemy');
    const me = (a) => (a && a.isPlayer ? ' me' : '');
    row.innerHTML = (killer ? `<span class="${cls(killer)}${me(killer)}">${esc(killer.name)}</span>` : '') +
      `<span class="w">${esc(weaponName)}${headshot ? ' <b>◎</b>' : ''}</span>` +
      `<span class="${cls(victim)}${me(victim)}">${esc(victim.name)}</span>`;
    this.el.killfeed.prepend(row);
    while (this.el.killfeed.children.length > 6) this.el.killfeed.lastChild.remove();
    setTimeout(() => row.remove(), 6000);
  }

  hitmarker(head, kill) {
    const h = this.el.hitmarker;
    h.className = kill ? 'kill' : head ? 'head' : 'hit';
    h.style.opacity = 1;
    this.hitUntil = performance.now() + (kill ? 350 : 160);
  }

  damageIndicator(angle) {
    const d = document.createElement('div');
    d.className = 'dmg-ind';
    d.style.transform = `translate(-50%,-50%) rotate(${angle}rad)`;
    this.el['dmg-indicators'].appendChild(d);
    setTimeout(() => d.remove(), 1200);
    this.dmgFlashUntil = performance.now() + 250;
  }

  // ---------------- 프레임 업데이트 ----------------
  update(g, cam) {
    const p = g.player, now = g.now, m = g.match, T = p.team;
    const t = performance.now();
    if (t > this.msgUntil) this.el['center-msg'].style.opacity = 0;
    if (t > this.toastUntil) this.el.toast.style.opacity = 0;
    if (t > this.hitUntil) this.el.hitmarker.style.opacity = 0;
    this.el['damage-flash'].style.opacity = t < this.dmgFlashUntil ? 0.35 : 0;

    if (m) {
      const c = m.core;
      let tl = m.timeLeft;
      if (m.phase === 'planted') tl = c.explodeAt - now;
      this._set('timer', m.phase === 'end' || m.phase === 'over' ? '—' : fmtTime(tl));
      this.el.timer.classList.toggle('planted', m.phase === 'planted');
      const side = m.sideOf(T) === 'atk' ? '공격' : '수비';
      const ph = m.phase === 'buy' ? ' · 구매 단계' : m.phase === 'planted' ? ' · 코어 설치됨' : '';
      this._set('round-info', `라운드 ${m.round}${m.overtime ? ' (연장)' : ''} · ${side}${ph}`);
      this._set('score-ally', String(m.score[T]));
      this._set('score-enemy', String(m.score[1 - T]));
      const alive = [0, 0];
      for (const a of g.actors) if (a.alive) alive[a.team]++;
      this._set('alive-ally', '●'.repeat(alive[T]) + '○'.repeat(Math.max(0, 5 - alive[T])));
      this._set('alive-enemy', '●'.repeat(alive[1 - T]) + '○'.repeat(Math.max(0, 5 - alive[1 - T])));
      this._set('credits', `¤ ${p.credits}`);
      this._set('phase-hint', m.phase === 'buy' ? `B: 구매창 · ${Math.ceil(m.timeLeft)}초 후 시작` : '');
      let core = '';
      if (p.hasCore) core = m.siteAt(p.pos) ? '◆ 코어 소지 — 4/F 길게 눌러 설치' : '◆ 코어 소지 중 (G: 버리기)';
      else if (m.phase === 'planted' && m.sideOf(T) === 'def') core = `◆ 코어 ${c.site} 사이트 — 4/F 길게 눌러 해체`;
      this._set('core-status', core);
    } else {
      this._set('timer', '연습');
      this._set('round-info', '사격 연습장 · B: 무기 선택 (무료) · 스킬 무제한');
      this._set('credits', '¤ ∞');
      const s = g.rangeStats;
      const acc = s.shots ? Math.round((s.hits / s.shots) * 100) : 0;
      const hs = s.hits ? Math.round((s.heads / s.hits) * 100) : 0;
      this.el['range-stats'].classList.remove('hidden');
      this._set('range-stats', `사격 ${s.shots} · 명중률 ${acc}% · 헤드샷 ${hs}% · 처치 ${s.kills}`);
    }

    this._set('hp', String(Math.ceil(Math.max(0, p.hp))));
    this._set('armor', String(Math.ceil(p.armor)));

    const w = p.weapon();
    this._set('weapon-name', w.def.name);
    this._set('mag', w.def.melee ? '—' : String(w.mag));
    this._set('reserve', w.def.melee ? '' : `/ ${w.reserve}`);
    this.el.mag.classList.toggle('low', !w.def.melee && w.mag <= Math.ceil(w.def.mag * 0.25));
    this._set('reload-hint', w.reloading ? '재장전 중…' : !w.def.melee && w.mag === 0 ? 'R: 재장전' : '');
    const slots = ['primary', 'secondary', 'melee'].map((s, i) => {
      const ww = p.weapons[s];
      return `<span class="${p.slot === s ? 'on' : ''}">${i + 1} ${ww ? ww.def.name : '—'}</span>`;
    }).join('');
    if (this.lastText.slots !== slots) { this.lastText.slots = slots; this.el.slots.innerHTML = slots; }

    this._updateAbilities(g);

    // 설치/해체 진행 바
    const prog = this.el.progress;
    let frac = 0, label = '';
    if (p.plantProgress > 0) { frac = p.plantProgress / RULES.plantTime; label = '코어 설치 중'; }
    else if (p.defuseProgress > 0 && p.doingAction) { frac = p.defuseProgress / RULES.defuseTime; label = '코어 해체 중'; }
    prog.classList.toggle('hidden', frac <= 0);
    if (frac > 0) { prog.querySelector('i').style.width = `${clamp(frac, 0, 1) * 100}%`; prog.querySelector('.label').textContent = label; }

    // 조준선 (탄퍼짐 시각화)
    const pxPerRad = window.innerHeight / (cam.vfov * Math.PI / 180);
    const spread = w.def.melee ? 0 : w.spreadFor(p, p.scoped);
    const gap = Math.min(60, 3 + spread * pxPerRad * 0.6);
    this.el.crosshair.style.setProperty('--gap', `${gap}px`);
    this.el.crosshair.style.display = (p.scoped && w.def.sniper) || !p.alive ? 'none' : '';
    this.el.scope.classList.toggle('hidden', !(p.scoped && w.def.sniper && p.alive));

    // 섬광 / 연막 오버레이
    const viewA = cam.actor;
    const blind = viewA && viewA.alive ? clamp((viewA.blindUntil - now) / Math.min(0.8, viewA.blindDur), 0, 1) : 0;
    this.el.blind.style.opacity = blind;
    let inSmoke = 0;
    for (const s of g.world.smokes) {
      const d = Math.hypot(cam.x - s.pos.x, cam.y - s.pos.y, cam.z - s.pos.z);
      const r = s.r * s.scale;
      if (d < r) inSmoke = Math.max(inSmoke, clamp((r - d) / 1.2, 0, 1));
    }
    this.el['smoke-overlay'].style.opacity = inSmoke * 0.92;

    // 관전
    const spec = !p.alive && viewA && viewA !== p;
    this.el.spectate.classList.toggle('hidden', p.alive);
    if (!p.alive) this._set('spectate', spec ? `관전 중: ${viewA.name}${g.spectate && now < g.spectate.until && viewA === g.spectate.target ? ' (킬캠)' : ''} · 클릭: 다음 아군` : '사망');

    this.drawMinimap(g);
    if (!this.el.scoreboard.classList.contains('hidden')) this.renderScoreboard(g);
  }

  _updateAbilities(g) {
    const p = g.player;
    const ag = AGENTS[p.agentId];
    let html = '';
    for (const k of ['C', 'Q', 'E', 'X']) {
      const ab = ag.abilities[k];
      let pips = '', cd = '';
      if (ab.kind === 'ult') {
        for (let i = 0; i < ab.cost; i++) pips += `<i class="${i < p.ult ? 'on' : ''}"></i>`;
      } else {
        for (let i = 0; i < ab.max; i++) pips += `<i class="${i < p.charges[k] ? 'on' : ''}"></i>`;
        if (ab.kind === 'free' && p.charges[k] < ab.max) cd = `<em>${Math.ceil(Math.max(0, p.cdReady[k] - g.now))}</em>`;
      }
      const ready = ab.kind === 'ult' ? p.ult >= ab.cost : p.charges[k] > 0;
      html += `<div class="ab ${ready ? 'ready' : ''} ${ab.kind}"><kbd>${k}</kbd><span>${esc(ab.name)}</span><div class="pips">${pips}</div>${cd}</div>`;
    }
    if (this.lastText.abilities !== html) { this.lastText.abilities = html; this.el.abilities.innerHTML = html; }
  }

  // ---------------- 미니맵 ----------------
  drawMinimap(g) {
    const ctx = this.mm, W = this.el.minimap.width, H = this.el.minimap.height;
    const b = g.map.bounds;
    const sx = W / (b.maxX - b.minX + 2), sz = H / (b.maxZ - b.minZ + 2);
    const s = Math.min(sx, sz);
    const ox = W / 2 - ((b.minX + b.maxX) / 2) * s, oz = H / 2 - ((b.minZ + b.maxZ) / 2) * s;
    const X = (x) => ox + x * s, Z = (z) => oz + z * s;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(20,24,30,0.72)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(80,86,96,0.55)';
    ctx.fillRect(X(b.minX), Z(b.minZ), (b.maxX - b.minX) * s, (b.maxZ - b.minZ) * s);
    for (const [k, site] of Object.entries(g.map.sites || {})) {
      ctx.fillStyle = 'rgba(255,209,102,0.18)';
      ctx.fillRect(X(site.min.x), Z(site.min.z), (site.max.x - site.min.x) * s, (site.max.z - site.min.z) * s);
      ctx.fillStyle = '#ffd166';
      ctx.font = 'bold 16px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(k, X(site.label.x), Z(site.label.z) + 6);
    }
    ctx.fillStyle = '#c8c2b6';
    for (const bx of g.world.boxes) {
      if (bx.min.y > 1.5 || bx.max.y < 0.5) continue;
      ctx.fillRect(X(bx.min.x), Z(bx.min.z), Math.max(1, (bx.max.x - bx.min.x) * s), Math.max(1, (bx.max.z - bx.min.z) * s));
    }
    ctx.fillStyle = 'rgba(95,211,255,0.8)';
    for (const bx of g.world.dynamic) ctx.fillRect(X(bx.min.x), Z(bx.min.z), Math.max(2, (bx.max.x - bx.min.x) * s), Math.max(2, (bx.max.z - bx.min.z) * s));
    for (const sm of g.world.smokes) {
      ctx.fillStyle = 'rgba(170,160,210,0.55)';
      ctx.beginPath(); ctx.arc(X(sm.pos.x), Z(sm.pos.z), Math.max(1, sm.r * sm.scale * s), 0, Math.PI * 2); ctx.fill();
    }
    const now = g.now, T = g.player.team;
    if (g.match) {
      const c = g.match.core;
      const cp = c.planted && !c.exploded ? c.plantPos : c.dropPos;
      if (cp && (g.match.sideOf(T) === 'atk' || c.planted)) {
        ctx.fillStyle = Math.sin(now * 8) > 0 ? '#ff3355' : '#ffd166';
        ctx.beginPath(); ctx.moveTo(X(cp.x), Z(cp.z) - 5); ctx.lineTo(X(cp.x) + 5, Z(cp.z)); ctx.lineTo(X(cp.x), Z(cp.z) + 5); ctx.lineTo(X(cp.x) - 5, Z(cp.z)); ctx.fill();
      }
    }
    const enemyColor = g.settings.colorblind ? '#ffc400' : '#ff4655';
    for (const a of g.actors) {
      if (!a.alive) {
        if (a.team === T && now - a.deathTime < 8) {
          ctx.strokeStyle = '#7fa8ff'; ctx.lineWidth = 2;
          const x = X(a.pos.x), z = Z(a.pos.z);
          ctx.beginPath(); ctx.moveTo(x - 3, z - 3); ctx.lineTo(x + 3, z + 3); ctx.moveTo(x + 3, z - 3); ctx.lineTo(x - 3, z + 3); ctx.stroke();
        }
        continue;
      }
      const ally = a.team === T;
      if (!ally && !(now < a.spotted[T] || now < a.revealedUntil)) continue;
      const x = X(a.pos.x), z = Z(a.pos.z);
      ctx.fillStyle = a.isPlayer ? '#ffffff' : ally ? '#4d9bff' : enemyColor;
      ctx.beginPath(); ctx.arc(x, z, a.isPlayer ? 5 : 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x, z); ctx.lineTo(x - Math.sin(a.yaw) * 9, z - Math.cos(a.yaw) * 9); ctx.stroke();
      if (a.hasCore && ally) { ctx.strokeStyle = '#ffd166'; ctx.beginPath(); ctx.arc(x, z, 7, 0, Math.PI * 2); ctx.stroke(); }
    }
  }

  // ---------------- 스코어보드 ----------------
  showScoreboard(v) { this.el.scoreboard.classList.toggle('hidden', !v); }

  renderScoreboard(g) {
    const T = g.player.team;
    const rows = (team) => g.actors.filter((a) => a.team === team && !a.isTarget)
      .sort((a, b) => b.kills - a.kills)
      .map((a) => `<tr class="${a.alive ? '' : 'dead'} ${a.isPlayer ? 'me' : ''}"><td><i style="background:${AGENTS[a.agentId].color}"></i>${esc(a.name)}</td><td>${AGENTS[a.agentId].name}</td><td>${a.kills}</td><td>${a.deaths}</td><td>${team === T ? '¤' + a.credits : ''}</td><td>${team === T && a.weapons.primary ? a.weapons.primary.def.name : ''}</td></tr>`).join('');
    const m = g.match;
    const html = `<h3>${m ? `아군 ${m.score[T]} : ${m.score[1 - T]} 적` : '연습장'}</h3>
      <table><thead><tr><th>이름</th><th>요원</th><th>K</th><th>D</th><th>크레딧</th><th>무기</th></tr></thead>
      <tbody class="ally">${rows(T)}</tbody><tbody class="enemy">${rows(1 - T)}</tbody></table>`;
    if (this.lastText.sb !== html) { this.lastText.sb = html; this.el.scoreboard.innerHTML = html; }
  }

  // ---------------- 구매창 ----------------
  get buyOpen() { return !this.el['buy-menu'].classList.contains('hidden'); }

  openBuy(g) { this.el['buy-menu'].classList.remove('hidden'); this.renderBuy(g); }
  closeBuy() { this.el['buy-menu'].classList.add('hidden'); }

  renderBuy(g) {
    const p = g.player;
    const free = !g.match;
    const round = g.match ? g.match.round : 0;
    const item = (id, name, price, owned, extra = '') => {
      const afford = free || p.credits >= price || owned;
      return `<button class="item ${owned ? 'owned' : ''} ${afford ? '' : 'poor'}" data-id="${id}">
        <span class="nm">${esc(name)}</span><span class="pr">${free ? '무료' : '¤' + price}</span>${extra}</button>`;
    };
    let html = `<div class="buy-head"><h2>구매</h2><div class="cr">¤ ${free ? '∞' : p.credits}</div>
      <button class="rebuy" data-act="rebuy">이전 구성 구매</button><button class="close" data-act="close">닫기 (B)</button></div>
      <p class="hint">좌클릭: 구매 · 우클릭: 이번 라운드 구매 취소(환불)</p><div class="cats">`;
    for (const cat of BUY_CATEGORIES) {
      html += `<div class="cat"><h4>${cat.name}</h4>`;
      for (const id of cat.items) {
        const d = WEAPONS[id];
        const owned = p.weapons[d.slot]?.def.id === id;
        const stats = `<span class="st">머리 ${d.dmg.head}${d.pellets ? '×' + d.pellets : ''} · 몸 ${d.dmg.body} · ${d.mag}발</span>`;
        html += item(id, d.name, d.price, owned, stats);
      }
      html += '</div>';
    }
    html += '<div class="cat"><h4>방어구</h4>';
    for (const ar of Object.values(ARMOR)) html += item(ar.id, ar.name, ar.price, p.armor >= ar.value && p.armorBoughtId === ar.id, `<span class="st">+${ar.value}</span>`);
    html += '<h4>스킬</h4>';
    const ag = AGENTS[p.agentId];
    for (const k of ['Q', 'C']) {
      const ab = ag.abilities[k];
      if (ab.kind !== 'buy') continue;
      const pips = Array.from({ length: ab.max }, (_, i) => `<i class="${i < p.charges[k] ? 'on' : ''}"></i>`).join('');
      html += item('ab' + k, `[${k}] ${ab.name}`, ab.price, p.charges[k] >= ab.max, `<span class="pips">${pips}</span>`);
    }
    html += `</div></div><p class="hint">라운드 ${round} · 살아남은 무기는 다음 라운드에 유지됩니다.</p>`;
    const el = this.el['buy-menu'];
    el.innerHTML = html;
    el.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.act === 'close') { g.toggleBuy(false); return; }
      if (b.dataset.act === 'rebuy') { g.rebuy(p); this.renderBuy(g); return; }
      if (b.dataset.id) { g.buy(p, b.dataset.id, true); this.renderBuy(g); }
    };
    el.oncontextmenu = (e) => {
      e.preventDefault();
      const b = e.target.closest('button');
      if (b && b.dataset.id) { g.sell(p, b.dataset.id); this.renderBuy(g); }
    };
  }
}

