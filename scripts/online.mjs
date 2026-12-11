// 온라인 멀티 스모크 테스트: 서버 실행 → 브라우저 2개가 같은 방에 입장 → 방장이 시작 → 실제 키 입력으로 이동/사격
// 사용: npm run build && node scripts/online.mjs
import { spawn, execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require(execSync('npm root -g').toString().trim() + '/playwright'); }
const { chromium } = pw;
const PORT = 8124;
const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'inherit' });
await new Promise((r) => setTimeout(r, 800));
mkdirSync('screenshots', { recursive: true });
const errors = [];
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const state = (page) => page.evaluate(() => {
  const g = window.__game;
  if (!g) return null;
  const p = g.player;
  return {
    id: p.id, team: p.team, pos: [+p.pos.x.toFixed(2), +p.pos.z.toFixed(2)], hp: p.hp, alive: p.alive, mag: p.weapon().mag,
    phase: g.match.phase, round: g.match.round, score: g.match.score.join(':'), pending: g.pending.length,
    others: g.actors.filter((a) => a !== p).map((a) => a.interp.length).reduce((x, y) => Math.min(x, y), 99),
    offset: g.timeOffset, over: g.over,
  };
});
try {
  const pages = [];
  for (const name of ['호스트', '게스트']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name} console: ${m.text()}`); });
    await page.goto(`http://localhost:${PORT}/?test`);
    await page.fill('#on-name', name);
    await page.fill('#on-room', 'smoke');
    await page.click('#btn-online');
    await page.waitForSelector('#lobby:not(.hidden)');
    pages.push(page);
  }
  const [host, guest] = pages;
  await host.waitForFunction(() => document.querySelectorAll('#lobby-t0 li:not(.bot), #lobby-t1 li:not(.bot)').length === 2);
  await guest.click('#lobby-agents .agent[data-v="mist"]');
  await host.waitForTimeout(300);
  await host.screenshot({ path: 'screenshots/online-lobby.png' });
  await host.click('#lobby-mode button[data-v="quick"]');
  await host.click('#btn-lobby-start');
  for (const p of pages) await p.waitForFunction(() => window.__game && window.__game.running && window.__game.timeOffset != null);
  await host.waitForTimeout(500);
  const s0 = await state(host), g0 = await state(guest);
  console.log('start', JSON.stringify(s0), JSON.stringify(g0));

  // 키 입력으로 이동 (구매 단계: 스폰 안)
  await host.keyboard.down('KeyW');
  await host.waitForTimeout(700);
  await host.keyboard.up('KeyW');
  await host.waitForTimeout(400);
  const s1 = await state(host);
  // 게스트 화면에서 본 호스트 위치 (보간)
  const seen = await guest.evaluate((id) => { const a = window.__game.byId.get(id); return [+a.pos.x.toFixed(2), +a.pos.z.toFixed(2)]; }, s1.id);
  console.log('after move', JSON.stringify(s1), 'guest sees host at', JSON.stringify(seen));
  const moved = Math.hypot(s1.pos[0] - s0.pos[0], s1.pos[1] - s0.pos[1]);
  if (moved < 1) errors.push(`호스트가 움직이지 않음 (${moved})`);
  const drift = Math.hypot(seen[0] - s1.pos[0], seen[1] - s1.pos[1]);
  if (drift > 0.5) errors.push(`예측 위치와 서버/상대 화면 위치 불일치 ${drift}`);

  // 구매 + 라이브 단계 대기 후 사격
  await host.evaluate(() => window.__game.buy(window.__game.player, 'handCannon'));
  await host.waitForTimeout(400);
  const bought = await host.evaluate(() => window.__game.player.weapons.secondary?.def.id);
  console.log('bought', bought);
  if (bought !== 'handCannon') errors.push('구매가 반영되지 않음');
  await host.screenshot({ path: 'screenshots/online-buy.png' });
  await host.waitForFunction(() => window.__game.match.phase === 'live', null, { timeout: 40000 });
  const m0 = (await state(host)).mag;
  await host.mouse.move(640, 360);
  await host.mouse.down();
  await host.waitForTimeout(400);
  await host.mouse.up();
  await host.waitForTimeout(400);
  const s2 = await state(host);
  const srvMag = await host.evaluate(() => window.__game.player.weapon().mag);
  console.log('fired', m0, '→', s2.mag, 'server-synced', srvMag);
  if (!(s2.mag < m0)) errors.push('사격이 반영되지 않음');
  await host.screenshot({ path: 'screenshots/online-live.png' });
  await guest.screenshot({ path: 'screenshots/online-guest.png' });

  // 게스트 이탈 → 봇 대체, 호스트는 계속
  await guest.close();
  await host.waitForTimeout(1500);
  const s3 = await state(host);
  console.log('after guest left', JSON.stringify(s3));
  if (!s3 || s3.over) errors.push('게스트 이탈 후 매치가 이어지지 않음');
} finally {
  await browser.close();
  srv.kill();
}
if (errors.length) { console.log('ERRORS:\n' + errors.join('\n')); process.exitCode = 1; } else console.log('online smoke ok');
