// 게임 서버 WebSocket 연결: 핑 측정 + 온라인 룸(로비/매치) 클라이언트

export function serverUrl() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

/** 서버 왕복 지연(RTT) 측정 — 기획서 Phase 4 "핑 테스트" */
export function pingTest(done, count = 8) {
  let ws;
  try { ws = new WebSocket(serverUrl()); } catch { done(null); return; }
  const samples = [];
  let sent = 0, finished = false, clients = null;
  const finish = (ok) => {
    if (finished) return;
    finished = true;
    try { ws.close(); } catch { /* 무시 */ }
    if (!ok || !samples.length) { done(null); return; }
    const avg = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
    done({ avg, min: Math.round(Math.min(...samples)), max: Math.round(Math.max(...samples)), clients });
  };
  const timer = setTimeout(() => finish(samples.length > 0), 5000);
  ws.onopen = () => {
    const tick = () => {
      if (finished) return;
      if (sent >= count) return;
      ws.send(JSON.stringify({ t: 'ping', c: performance.now() }));
      sent++;
      setTimeout(tick, 150);
    };
    tick();
  };
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.t === 'pong') {
      samples.push(performance.now() - msg.c);
      if (msg.clients != null) clients = msg.clients;
      if (samples.length >= count) { clearTimeout(timer); finish(true); }
    }
  };
  ws.onerror = () => { clearTimeout(timer); finish(false); };
}

/** 온라인 룸 연결. onMessage 하나로 모든 서버 메시지를 받는다 (게임 중에는 Game이 가로챈다). */
export class NetClient {
  constructor({ room = 'lobby', name = 'player', agentId } = {}) {
    this.ws = new WebSocket(serverUrl());
    this.id = null;
    this.room = room;
    this.onMessage = null; // 게임 진행 중 스냅샷 처리기
    this.onLobbyMessage = null; // 로비/제어 메시지 처리기
    this.onClose = null;
    this.closed = false;
    this.ws.onopen = () => {
      this.send({ t: 'join', room, name });
      if (agentId) this.send({ t: 'lobby', agentId });
    };
    this.ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.t === 'welcome') { this.id = msg.id; this.room = msg.room; }
      if (msg.t === 's') { if (this.onMessage) this.onMessage(msg); return; }
      if (this.onLobbyMessage) this.onLobbyMessage(msg);
    };
    this.ws.onclose = () => {
      if (this.closed) return;
      this.closed = true;
      if (this.onClose) this.onClose();
    };
  }

  send(obj) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj)); }

  close() { this.closed = true; try { this.ws.close(); } catch { /* 무시 */ } }
}
