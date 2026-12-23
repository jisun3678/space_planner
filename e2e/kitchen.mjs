// 부엌 쪽을 위에서, 비스듬히, 걸어 들어가서 찍는다(저장 가로챔).
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import puppeteer from 'puppeteer-core';
const tag = process.argv[2] ?? 'k';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new', args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.setRequestInterception(true);
page.on('request', (r) => {
  if (r.method() !== 'GET' && /\/api\/project/.test(r.url())) r.respond({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  else r.continue();
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clickText = (l) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(t) && !x.disabled); b?.click(); return Boolean(b); }, l);
const toScreen = (x, y) => page.evaluate((px, py) => {
  const p = new DOMPoint(px, py).matrixTransform(document.querySelector('svg.plan2d').getScreenCTM());
  return { x: p.x, y: p.y };
}, x, y);
const eye = () => page.evaluate(() => {
  const g = document.querySelector('.plan2d .eye'); if (!g) return null;
  const m = /translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\)/.exec(g.getAttribute('transform'));
  return { x: +m[1], y: +m[2], yaw: +m[3] };
});
await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
await page.waitForSelector('.workspace', { timeout: 30000 });
await wait(1500);
await clickText('2 가구 배치'); await wait(800);
await clickText('위에서 보기'); await wait(1200);
await page.screenshot({ path: `${OUT}/${tag}_top.png` });
await clickText('들어가 보기'); await wait(1200);
async function standLook(px, py, yaw, name) {
  const s = await toScreen(px, py);
  await page.mouse.click(s.x, s.y);
  await wait(900);
  await page.evaluate(() => document.querySelector('.scene3d').focus());
  for (let i = 0; i < 60; i++) {
    const e = await eye();
    const diff = ((yaw - e.yaw + 540) % 360) - 180;
    if (Math.abs(diff) < 4) break;
    const key = diff > 0 ? 'KeyE' : 'KeyQ';
    await page.keyboard.down(key); await wait(Math.min(400, Math.max(40, Math.abs(diff) * 9))); await page.keyboard.up(key);
    await wait(120);
  }
  await wait(900);
  console.log(name, JSON.stringify(await eye()));
  await page.screenshot({ path: `${OUT}/${name}.png` });
}
await standLook(760, 1280, 90, `${tag}_walk_a`);
await standLook(560, 1700, 150, `${tag}_walk_b`);
console.log('console issues:', logs.length ? logs.join('\n') : 'none');
await browser.close();
