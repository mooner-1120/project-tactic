// 키보드/마우스 입력 + 포인터 락
const BLOCK_DEFAULT = new Set(['Tab', 'Space', 'KeyQ', 'KeyE', 'KeyC', 'KeyX', 'KeyB', 'KeyF', 'KeyG', 'KeyR', 'ControlLeft', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'KeyW', 'KeyA', 'KeyS', 'KeyD']);

export class Input {
  constructor(target) {
    this.target = target;
    this.keys = new Set();
    this.pressed = new Set();
    this.buttons = new Set();
    this.btnPressed = new Set();
    this.dx = 0;
    this.dy = 0;
    this.wheel = 0;
    this.locked = false;
    this.enabled = true;
    this.onKey = null; // (code, event) 콜백 — 포인터 락 재요청 등 사용자 제스처가 필요한 처리용

    this._kd = (e) => {
      if (!this.enabled) return;
      if (BLOCK_DEFAULT.has(e.code) && (this.locked || e.code === 'Tab')) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
      if (this.onKey) this.onKey(e.code, e);
    };
    this._ku = (e) => { this.keys.delete(e.code); };
    this._md = (e) => {
      if (!this.enabled) return;
      if (!this.buttons.has(e.button)) this.btnPressed.add(e.button);
      this.buttons.add(e.button);
    };
    this._mu = (e) => { this.buttons.delete(e.button); };
    this._mm = (e) => {
      if (!this.locked) return;
      this.dx += e.movementX || 0;
      this.dy += e.movementY || 0;
    };
    this._wh = (e) => { if (this.locked) { this.wheel += Math.sign(e.deltaY); e.preventDefault(); } };
    this._plc = () => {
      this.locked = document.pointerLockElement === this.target;
      if (!this.locked) { this.keys.clear(); this.buttons.clear(); }
      if (this.onLockChange) this.onLockChange(this.locked);
    };
    this._blur = () => { this.keys.clear(); this.buttons.clear(); };
    this._ctx = (e) => { if (this.locked) e.preventDefault(); };

    window.addEventListener('keydown', this._kd);
    window.addEventListener('keyup', this._ku);
    window.addEventListener('mousedown', this._md);
    window.addEventListener('mouseup', this._mu);
    window.addEventListener('mousemove', this._mm);
    window.addEventListener('wheel', this._wh, { passive: false });
    window.addEventListener('blur', this._blur);
    window.addEventListener('contextmenu', this._ctx);
    document.addEventListener('pointerlockchange', this._plc);
  }

  lock() {
    try {
      const p = this.target.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(() => { try { this.target.requestPointerLock(); } catch { /* 무시 */ } });
    } catch {
      try { this.target.requestPointerLock(); } catch { /* 무시 */ }
    }
  }

  unlock() { if (document.pointerLockElement) document.exitPointerLock(); }

  down(code) { return this.keys.has(code); }
  hit(code) { return this.pressed.has(code); }
  mouse(b) { return this.buttons.has(b); }
  click(b) { return this.btnPressed.has(b); }

  endFrame() {
    this.pressed.clear();
    this.btnPressed.clear();
    this.dx = 0;
    this.dy = 0;
    this.wheel = 0;
  }

  dispose() {
    window.removeEventListener('keydown', this._kd);
    window.removeEventListener('keyup', this._ku);
    window.removeEventListener('mousedown', this._md);
    window.removeEventListener('mouseup', this._mu);
    window.removeEventListener('mousemove', this._mm);
    window.removeEventListener('wheel', this._wh);
    window.removeEventListener('blur', this._blur);
    window.removeEventListener('contextmenu', this._ctx);
    document.removeEventListener('pointerlockchange', this._plc);
  }
}
