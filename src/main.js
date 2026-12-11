import { AGENT_LIST, AGENTS } from '../shared/agents.js';
import { Game } from './game/game.js';
import { Hud } from './ui/hud.js';
import { Audio } from './audio.js';
import { pingTest, NetClient } from './net.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const DEFAULT_SETTINGS = { sens: 1, fov: 103, volume: 0.6, colorblind: false, leftHand: false, flashSelf: false };
const settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('tactic.settings') || '{}') };
const choice = { mode: 'quick', agentId: 'volt', difficulty: 'normal', startSide: 'atk', name: '', room: '', ...JSON.parse(localStorage.getItem('tactic.choice') || '{}') };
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

const agentCards = () => AGENT_LIST.map((a) => `
  <button class="agent" data-v="${a.id}" style="--c:${a.color}">
    <div class="nm">${esc(a.name)}</div><div class="role">${esc(a.role)}</div>
    <ul>${['Q', 'E', 'C', 'X'].map((k) => {
      const ab = a.abilities[k];
      const tag = ab.kind === 'buy' ? `¤${ab.price}` : ab.kind === 'free' ? `${ab.cooldown}초` : `${ab.cost}P`;
      return `<li title="${esc(ab.desc)}"><b>${k}</b>${esc(ab.name)} <small>(${tag})</small></li>`;
    }).join('')}</ul>
  </button>`).join('');
if (!AGENTS[choice.agentId]) choice.agentId = 'volt';
const agentPickers = [];
function bindAgents(el, onPick) {
  el.innerHTML = agentCards();
  const sync = () => el.querySelectorAll('.agent').forEach((b) => b.classList.toggle('on', b.dataset.v === choice.agentId));
  el.addEventListener('click', (e) => {
    const b = e.target.closest('.agent');
    if (!b) return;
    choice.agentId = b.dataset.v;
    agentPickers.forEach((f) => f());
    save();
    audio.init();
    audio.ui();
    if (onPick) onPick(choice.agentId);
  });
  agentPickers.push(sync);
  sync();
}
bindAgents($('agent-choices'));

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
      online: false,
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
  if (net) { net.close(); net = null; }
  $('pause').classList.add('hidden');
  $('result').classList.add('hidden');
  $('lobby').classList.add('hidden');
  $('menu').classList.remove('hidden');
}

function showResult({ win, score, actors, online }) {
  if (!game) return;
  const myTeam = game.player.team;
  const rows = actors.filter((a) => !a.isTarget).sort((a, b) => (a.team !== myTeam) - (b.team !== myTeam) || b.kills - a.kills)
    .map((a) => `<tr style="color:${a.team === myTeam ? 'var(--ally)' : 'var(--enemy)'};${a.isPlayer ? 'font-weight:800' : ''}"><td>${esc(a.name)}</td><td>${AGENTS[a.agentId].name}</td><td>${a.kills}</td><td>${a.deaths}</td></tr>`).join('');
  $('btn-menu').textContent = online ? '로비로' : '메인 메뉴';
  $('result-title').textContent = win ? '승리' : '패배';
  $('result-title').style.color = win ? '#5cf28a' : '#ff6b6b';
  $('result-score').textContent = `${score[0]} : ${score[1]}`;
  $('result-table').innerHTML = `<table><thead><tr><th>이름</th><th>요원</th><th>킬</th><th>데스</th></tr></thead><tbody>${rows}</tbody></table>`;
  game.destroy();
  game = null;
  $('result').classList.remove('hidden');
}

$('btn-start').addEventListener('click', startGame);
$('btn-menu').addEventListener('click', () => {
  if (net) { $('result').classList.add('hidden'); showLobby(); } else quitToMenu();
});
$('btn-resume').addEventListener('click', () => game && game.setPaused(false));
$('btn-quit').addEventListener('click', quitToMenu);

// ---------------- 온라인 ----------------
let net = null;
let lobby = null;
let lobbyWait = '';
$('on-name').value = choice.name || '';
$('on-room').value = choice.room || '';

function showLobby() {
  $('menu').classList.add('hidden');
  if (!game) $('lobby').classList.remove('hidden');
  renderLobby();
}

function renderLobby() {
  if (!lobby || !net) return;
  $('lobby-room').textContent = `#${lobby.room}`;
  const isHost = lobby.host === net.id;
  const inMatch = lobby.state === 'match';
  for (const team of [0, 1]) {
    const ps = lobby.players.filter((p) => p.team === team);
    const li = ps.map((p) => `<li class="${p.id === net.id ? 'me' : ''}"><span>${esc(p.name)}${p.id === lobby.host ? ' 👑' : ''}</span><small>${esc(AGENTS[p.agentId]?.name || '')}${p.inMatch ? ' · 경기 중' : ''}</small></li>`);
    for (let i = ps.length; i < 5; i++) li.push('<li class="bot"><span>봇</span><small>빈 자리</small></li>');
    $(`lobby-t${team}`).innerHTML = li.join('');
  }
  for (const [id, key] of [['lobby-mode', 'matchMode'], ['lobby-diff', 'difficulty']]) {
    $(id).querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === lobby.settings[key]));
  }
  $('lobby-host').classList.toggle('locked', !isHost || inMatch);
  $('btn-lobby-start').disabled = !isHost || inMatch;
  $('btn-lobby-start').style.opacity = !isHost || inMatch ? 0.4 : 1;
  $('lobby-note').textContent = inMatch ? '매치 진행 중' : isHost ? '방장입니다 — 모드를 고르고 매치를 시작하세요' : '방장이 매치를 시작하길 기다리는 중';
  $('lobby-status').textContent = lobbyWait;
}

function onLobbyMessage(msg) {
  switch (msg.t) {
    case 'lobby':
      lobby = msg;
      if (msg.state === 'lobby') lobbyWait = '';
      renderLobby();
      if (!game && $('result').classList.contains('hidden')) showLobby();
      break;
    case 'wait': lobbyWait = msg.reason; renderLobby(); break;
    case 'error':
      $('online-status').textContent = msg.reason === 'room_full' ? '방이 가득 찼습니다' : `오류: ${msg.reason}`;
      break;
    case 'start': startOnline(msg); break;
    case 'server_shutdown': $('online-status').textContent = '서버가 재시작됩니다'; break;
  }
}

function connectOnline() {
  audio.init();
  choice.name = $('on-name').value.trim().slice(0, 16);
  choice.room = $('on-room').value.trim().replace(/[^\w-]/g, '').slice(0, 32);
  save();
  if (net) net.close();
  $('online-status').textContent = '접속 중…';
  net = new NetClient({ room: choice.room || 'lobby', name: choice.name || '플레이어', agentId: choice.agentId });
  window.__net = net;
  net.onLobbyMessage = onLobbyMessage;
  const me = net;
  net.onClose = () => {
    if (net !== me) return;
    const wasInGame = !!game;
    quitToMenu();
    $('online-status').textContent = wasInGame ? '서버 연결이 끊겼습니다' : '서버에 연결할 수 없습니다';
  };
}

function startOnline(start) {
  if (game) { game.destroy(); game = null; }
  $('lobby').classList.add('hidden');
  $('result').classList.add('hidden');
  $('menu').classList.add('hidden');
  game = new Game({ opts: { online: true, start, test: testMode }, settings, audio, hud, root: $('game-root'), net });
  game.onMatchEnd = showResult;
  window.__game = game;
  game.start();
  if (!testMode) game.input.lock();
}

$('btn-online').addEventListener('click', connectOnline);
$('btn-lobby-leave').addEventListener('click', quitToMenu);
$('btn-team0').addEventListener('click', () => net && net.send({ t: 'lobby', team: 0 }));
$('btn-team1').addEventListener('click', () => net && net.send({ t: 'lobby', team: 1 }));
bindAgents($('lobby-agents'), (agentId) => net && net.send({ t: 'lobby', agentId }));
for (const [id, key] of [['lobby-mode', 'matchMode'], ['lobby-diff', 'difficulty']]) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !lobby) return;
    lobby.settings[key] = b.dataset.v;
    renderLobby();
  });
}
$('btn-lobby-start').addEventListener('click', () => {
  if (!net || !lobby) return;
  net.send({ t: 'start', matchMode: lobby.settings.matchMode, difficulty: lobby.settings.difficulty });
});
if (params.has('room')) { $('on-room').value = params.get('room'); }
