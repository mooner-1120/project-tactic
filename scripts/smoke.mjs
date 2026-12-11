// 헤드리스 스모크 테스트: 서버 실행 → 브라우저에서 경기 시작 → 시뮬레이션 빨리 감기 → 오류/라운드 진행 확인
// 사용: npm run build && node scripts/smoke.mjs  (playwright 필요)
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require(execSync('npm root -g').toString().trim() + '/playwright'); }
const { chromium } = pw;
const PORT = 8123;
const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'inherit' });
await new Promise((r) => setTimeout(r, 800));
mkdirSync('screenshots', { recursive: true });
const errors = [];
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(`http://localhost:${PORT}/?test&autoplay`);
  await page.screenshot({ path: 'screenshots/menu.png' });

  const mode = process.argv[2] || 'quick';
  await page.click(`#mode-choices button[data-v="${mode}"]`);
  await page.click('#btn-start');
  await page.waitForFunction(() => window.__game && window.__game.running);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `screenshots/${mode}-start.png` });

  if (mode !== 'range') {
    // 구매 단계 → 라이브까지 진행 후 스크린샷
    await page.evaluate(() => window.__game.advance(40));
    await page.waitForTimeout(500);
    await page.screenshot({ path: `screenshots/${mode}-live.png` });
    const log = [];
    for (let i = 0; i < 500; i++) {
      const s = await page.evaluate(() => {
        const g = window.__game;
        if (!g) return null;
        g.advance(10);
        const m = g.match;
        return { round: m.round, phase: m.phase, score: m.score.join(':'), alive: g.actors.map((a) => a.alive ? 1 : 0).join(''), planted: m.core.planted, over: !!g.over, hist: m.history.map((h) => h.reason) };
      });
      if (!s) break;
      log.push(s);
      if (s.over) break;
    }
    const last = log[log.length - 1];
    console.log('rounds played:', last?.round, 'score', last?.score, 'over', last?.over);
    console.log('round results:', JSON.stringify(last?.hist));
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `screenshots/${mode}-end.png` });
  } else {
    await page.evaluate(() => { const g = window.__game; const p = g.player; p.yaw = 0; p.pitch = -0.05; g.buy(p, 'assault'); });
    for (let i = 0; i < 20; i++) await page.evaluate(() => { const g = window.__game; g.fire(g.player); g.advance(0.12); });
    await page.waitForTimeout(300);
    await page.screenshot({ path: 'screenshots/range.png' });
    console.log('range stats', JSON.stringify(await page.evaluate(() => window.__game.rangeStats)));
  }
} finally {
  await browser.close();
  srv.kill();
}
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no browser errors');
process.exit(errors.length ? 1 : 0);
