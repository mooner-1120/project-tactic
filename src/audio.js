// WebAudio 합성 사운드 (에셋 없이). 거리별 3단계 감쇠 + 좌우 패닝 (기획서 11장)

export class Audio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.volume = 0.6;
  }

  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(this.ctx.destination);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const ch = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
  }

  setVolume(v) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  /** 거리 3단계: 근거리(<15m) / 중거리(<40m, 저역통과) / 원거리 */
  _spatial(pos, listener) {
    if (!pos || !listener) return { gain: 1, pan: 0, lp: 16000 };
    const dx = pos.x - listener.pos.x, dz = pos.z - listener.pos.z;
    const d = Math.hypot(dx, dz, (pos.y || 0) - (listener.pos.y || 0));
    let gain, lp;
    if (d < 15) { gain = 1 - d / 40; lp = 14000; }
    else if (d < 40) { gain = 0.45 - (d - 15) / 100; lp = 3500; }
    else { gain = Math.max(0, 0.15 * (1 - (d - 40) / 70)); lp = 1200; }
    const rx = Math.cos(listener.yaw), rz = -Math.sin(listener.yaw);
    const pan = d > 0.5 ? Math.max(-1, Math.min(1, (dx * rx + dz * rz) / d)) : 0;
    return { gain, pan, lp, d };
  }

  _chain(sp, gainMul = 1) {
    const c = this.ctx;
    const g = c.createGain();
    g.gain.value = 0;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = sp.lp;
    const pan = c.createStereoPanner ? c.createStereoPanner() : null;
    g.connect(lp);
    if (pan) { pan.pan.value = sp.pan * 0.85; lp.connect(pan); pan.connect(this.master); } else lp.connect(this.master);
    return { g, peak: sp.gain * gainMul };
  }

  _noise(sp, { dur = 0.1, freq = 2000, q = 0.8, type = 'bandpass', gain = 1, attack = 0.002 }) {
    if (!this.ctx || sp.gain <= 0.001) return;
    const c = this.ctx, t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const { g, peak } = this._chain(sp, gain);
    src.connect(f); f.connect(g);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
  }

  _tone(sp, { freq = 440, dur = 0.1, type = 'sine', gain = 0.3, slide = 0 }) {
    if (!this.ctx || sp.gain <= 0.001) return;
    const c = this.ctx, t = c.currentTime;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
    const { g, peak } = this._chain(sp, gain);
    o.connect(g);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  shot(def, pos, listener, self) {
    if (!this.ctx) return;
    const sp = self ? { gain: 0.8, pan: 0, lp: 16000 } : this._spatial(pos, listener);
    const cat = def.category;
    if (cat === 'melee') { this._noise(sp, { dur: 0.12, freq: 3000, q: 2, gain: 0.25 }); return; }
    const cfg = {
      sidearm: { dur: 0.12, freq: 1800, thump: 140 },
      smg: { dur: 0.09, freq: 2200, thump: 160 },
      shotgun: { dur: 0.3, freq: 900, thump: 80 },
      rifle: { dur: 0.16, freq: 1400, thump: 110 },
      sniper: { dur: 0.5, freq: 700, thump: 60 },
      turret: { dur: 0.06, freq: 3000, thump: 300 },
    }[cat] || { dur: 0.12, freq: 1500, thump: 120 };
    this._noise(sp, { dur: cfg.dur, freq: cfg.freq, q: 0.7, gain: 0.55 });
    this._tone(sp, { freq: cfg.thump, dur: cfg.dur * 0.8, type: 'triangle', gain: 0.5, slide: 0.4 });
  }

  step(pos, listener) {
    const sp = this._spatial(pos, listener);
    if (sp.d > 24) return;
    sp.gain *= 0.9;
    this._noise(sp, { dur: 0.06, freq: 500 + Math.random() * 200, q: 1.2, gain: 0.5 });
  }

  selfStep() { this._noise({ gain: 0.12, pan: 0, lp: 3000 }, { dur: 0.05, freq: 450, q: 1, gain: 1 }); }

  beep(pos, listener, freq = 1000) {
    const sp = this._spatial(pos, listener);
    sp.gain = Math.max(sp.gain, 0.12);
    this._tone(sp, { freq, dur: 0.09, type: 'square', gain: 0.18 });
  }

  hitmarker(head) {
    this._tone({ gain: 1, pan: 0, lp: 16000 }, { freq: head ? 1600 : 1100, dur: 0.06, type: 'square', gain: 0.12 });
  }

  killConfirm() {
    const sp = { gain: 1, pan: 0, lp: 16000 };
    this._tone(sp, { freq: 880, dur: 0.12, type: 'triangle', gain: 0.25 });
    setTimeout(() => this._tone(sp, { freq: 1320, dur: 0.16, type: 'triangle', gain: 0.25 }), 70);
  }

  hurt() { this._noise({ gain: 1, pan: 0, lp: 1500 }, { dur: 0.15, freq: 300, q: 0.7, gain: 0.35 }); }

  flashBang(pos, listener) {
    const sp = this._spatial(pos, listener);
    this._tone(sp, { freq: 2400, dur: 0.6, type: 'sine', gain: 0.25, slide: 0.6 });
    this._noise(sp, { dur: 0.2, freq: 2500, gain: 0.4 });
  }

  explosion(pos, listener) {
    const sp = this._spatial(pos, listener);
    sp.gain = Math.max(0.5, sp.gain);
    this._noise(sp, { dur: 1.6, freq: 250, q: 0.4, type: 'lowpass', gain: 1.0 });
    this._tone(sp, { freq: 70, dur: 1.2, type: 'sine', gain: 0.8, slide: 0.4 });
  }

  breakSound(pos, listener) { this._noise(this._spatial(pos, listener), { dur: 0.25, freq: 1200, gain: 0.4 }); }
  alarm(pos, listener) { const sp = this._spatial(pos, listener); sp.gain = Math.max(sp.gain, 0.3); this._tone(sp, { freq: 1400, dur: 0.3, type: 'sawtooth', gain: 0.15 }); }

  ability(id) {
    const sp = { gain: 0.6, pan: 0, lp: 12000 };
    if (id === 'dash') this._noise(sp, { dur: 0.25, freq: 900, q: 0.5, gain: 0.4 });
    else this._tone(sp, { freq: 520, dur: 0.15, type: 'triangle', gain: 0.2, slide: 1.6 });
  }

  ui(kind = 'click') {
    const sp = { gain: 0.5, pan: 0, lp: 16000 };
    if (kind === 'buy') this._tone(sp, { freq: 1200, dur: 0.07, type: 'sine', gain: 0.2 });
    else if (kind === 'deny') this._tone(sp, { freq: 220, dur: 0.12, type: 'square', gain: 0.1 });
    else if (kind === 'round') { this._tone(sp, { freq: 660, dur: 0.25, type: 'triangle', gain: 0.3 }); setTimeout(() => this._tone(sp, { freq: 990, dur: 0.35, type: 'triangle', gain: 0.3 }), 160); }
    else this._tone(sp, { freq: 900, dur: 0.04, type: 'sine', gain: 0.12 });
  }

  reload() { this._noise({ gain: 0.4, pan: 0.2, lp: 8000 }, { dur: 0.08, freq: 2500, q: 3, gain: 0.5 }); }
}
