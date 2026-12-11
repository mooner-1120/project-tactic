import { AGENT_LIST, AGENTS } from '../shared/agents.js';
import { Game } from './game/game.js';
import { Hud } from './ui/hud.js';
import { Audio } from './audio.js';
import { pingTest } from './net.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const DEFAULT_SETTINGS = { sens: 1, fov: 103, volume: 0.6, colorblind: false, leftHand: false, flashSelf: false };
const settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('tactic.settings') || '{}') };
const choice = { mode: 'quick', agentId: 'volt', difficulty: 'normal', startSide: 'atk', ...JSON.parse(localStorage.getItem('tactic.choice') || '{}') };
const save = () => {
  localStorage.setItem('tactic.settings', JSON.stringify(settings));
  localStorage.setItem('tactic.choice', JSON.stringify(choice));
};

const audio = new Audio();
audio.setVolume(settings.volume);
const hud = new Hud();
let game = null;
const params = new URLSearchParams(location.search);
const testMode = params.has('test');

// ---------------- 메뉴 ----------------
function bindChoices(id, key) {
  const el = $(id);
  const sync = () => el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === choice[key]));
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    choice[key] = b.dataset.v;
    sync();
    save();
    audio.init();
    audio.ui();
  });
  sync();
}
bindChoices('mode-choices', 'mode');
bindChoices('diff-choices', 'difficulty');
bindChoices('side-choices', 'startSide');

const agentsEl = $('agent-choices');
agentsEl.innerHTML = AGENT_LIST.map((a) => `
  <button class="agent" data-v="${a.id}" style="--c:${a.color}">
    <div class="nm">${esc(a.name)}</div><div class="role">${esc(a.role)}</div>
    <ul>${['Q', 'E', 'C', 'X'].map((k) => {
      const ab = a.abilities[k];
      const tag = ab.kind === 'buy' ? `¤${ab.price}` : ab.kind === 'free' ? `${ab.cooldown}초` : `${ab.cost}P`;
      return `<li title="${esc(ab.desc)}"><b>${k}</b>${esc(ab.name)} <small>(${tag})</small></li>`;
    }).join('')}</ul>
  </button>`).join('');
const syncAgents = () => agentsEl.querySelectorAll('.agent').forEach((b) => b.classList.toggle('on', b.dataset.v === choice.agentId));
agentsEl.addEventListener('click', (e) => {
  const b = e.target.closest('.agent');
  if (!b) return;
  choice.agentId = b.dataset.v;
  syncAgents();
  save();
  audio.init();
  audio.ui();
});
if (!AGENTS[choice.agentId]) choice.agentId = 'volt';
syncAgents();

function bindRange(id, out, key, fmt = (v) => v) {
  const el = $(id), o = $(out);
  el.value = settings[key];
  o.textContent = fmt(settings[key]);
  el.addEventListener('input', () => {
    settings[key] = parseFloat(el.value);
    o.textContent = fmt(settings[key]);
    if (key === 'volume') audio.setVolume(settings.volume);
    save();
  });
}
bindRange('set-sens', 'out-sens', 'sens', (v) => Number(v).toFixed(2));
bindRange('set-fov', 'out-fov', 'fov');
bindRange('set-vol', 'out-vol', 'volume', (v) => `${Math.round(v * 100)}%`);
for (const [id, key] of [['set-cb', 'colorblind'], ['set-left', 'leftHand'], ['set-flashself', 'flashSelf']]) {
  const el = $(id);
  el.checked = !!settings[key];
  el.addEventListener('change', () => { settings[key] = el.checked; save(); });
}

$('btn-ping').addEventListener('click', () => {
  $('ping-result').textContent = '측정 중…';
  pingTest((r) => {
    $('ping-result').textContent = r ? `서버 RTT 평균 ${r.avg}ms (최소 ${r.min} / 최대 ${r.max}) · 접속자 ${r.clients ?? '?'}` : '게임 서버에 연결할 수 없습니다 (npm start로 실행 중인지 확인)';
  });
});

// ---------------- 게임 시작 / 종료 ----------------
function startGame() {
  audio.init();
  $('menu').classList.add('hidden');
  $('result').classList.add('hidden');
  $('loading').classList.remove('hidden');
  setTimeout(() => {
    const opts = {
      mode: choice.mode === 'range' ? 'range' : 'match',
      matchMode: choice.mode === 'full' ? 'full' : 'quick',
      agentId: choice.agentId,
      difficulty: choice.difficulty,
      startSide: choice.startSide,
      test: testMode,
      autoplay: params.has('autoplay'),
    };
    game = new Game({ opts, settings, audio, hud, root: $('game-root') });
    game.onMatchEnd = showResult;
    window.__game = game;
    $('loading').classList.add('hidden');
    game.start();
    if (!testMode) game.input.lock();
  }, 30);
}

function quitToMenu() {
  if (game) { game.destroy(); game = null; window.__game = null; }
  $('pause').classList.add('hidden');
  $('result').classList.add('hidden');
  $('menu').classList.remove('hidden');
}

function showResult({ win, score, actors }) {
  if (!game) return;
  const rows = actors.filter((a) => !a.isTarget).sort((a, b) => a.team - b.team || b.kills - a.kills)
    .map((a) => `<tr style="color:${a.team === 0 ? 'var(--ally)' : 'var(--enemy)'};${a.isPlayer ? 'font-weight:800' : ''}"><td>${esc(a.name)}</td><td>${AGENTS[a.agentId].name}</td><td>${a.kills}</td><td>${a.deaths}</td></tr>`).join('');
  $('result-title').textContent = win ? '승리' : '패배';
  $('result-title').style.color = win ? '#5cf28a' : '#ff6b6b';
  $('result-score').textContent = `${score[0]} : ${score[1]}`;
  $('result-table').innerHTML = `<table><thead><tr><th>이름</th><th>요원</th><th>킬</th><th>데스</th></tr></thead><tbody>${rows}</tbody></table>`;
  game.destroy();
  game = null;
  $('result').classList.remove('hidden');
}

$('btn-start').addEventListener('click', startGame);
$('btn-menu').addEventListener('click', quitToMenu);
$('btn-resume').addEventListener('click', () => game && game.setPaused(false));
$('btn-quit').addEventListener('click', quitToMenu);
