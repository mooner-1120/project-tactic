// 게임 서버 WebSocket 연결 (Phase 4 기반). 현재는 핑 측정 + 룸 접속 클라이언트만 제공.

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

/** 룸 접속 클라이언트 (멀티플레이 개발용 골격) */
export class NetClient {
  constructor({ room = 'lobby', name = 'player', onMessage } = {}) {
    this.ws = new WebSocket(serverUrl());
    this.id = null;
    this.onMessage = onMessage;
    this.ws.onopen = () => this.send({ t: 'join', room, name });
    this.ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.t === 'welcome') this.id = msg.id;
      if (this.onMessage) this.onMessage(msg);
    };
  }

  send(obj) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj)); }

  /** 입력 전송 (서버 권위 구조: 클라이언트는 입력만 보낸다) */
  sendInput(seq, input) { this.send({ t: 'input', seq, ...input }); }

  close() { this.ws.close(); }
}
