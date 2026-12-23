// 사진처럼 보기(실험)를 돌려 한 장 찍는다(36㎡ 저장본, AI 호출 없음, 배치 변경 없음).
// 사용: node photo.mjs <이름> <x> <y> <yaw> ['{"samples":200}']
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
const [tag, x, y, yaw, override] = process.argv.slice(2);
const STATE = STATE36;
const before = fs.readFileSync(STATE, 'utf8');
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new', args: ['--enable-unsafe-webgpu'], defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text().slice(0, 400)}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message.slice(0, 400)}`));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clickText = (l) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((v) => v.textContent.trim() === t && !v.disabled); b?.click(); return Boolean(b); }, l);
const toScreen = (px, py) => page.evaluate((a, b) => { const p = new DOMPoint(a, b).matrixTransform(document.querySelector('svg.plan2d').getScreenCTM()); return { x: p.x, y: p.y }; }, px, py);
const eye = () => page.evaluate(() => {
  const g = document.querySelector('.plan2d .eye'); if (!g) return null;
  const m = /translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\)/.exec(g.getAttribute('transform'));
  return { x: +m[1], y: +m[2], yaw: +m[3] };
});
const clip = () => page.evaluate(() => { const b = document.querySelector('.scene3d').getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
const legend = () => page.evaluate(() => document.querySelector('.pane .legend [role=status]')?.textContent ?? null);

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
await page.waitForSelector('.workspace', { timeout: 30000 });
await wait(1500);
if (override) await page.evaluate((v) => localStorage.setItem('photo', v), override); else await page.evaluate(() => localStorage.removeItem('photo'));
await clickText('들어가 보기'); await wait(1200);
const s = await toScreen(+x, +y);
await page.mouse.click(s.x, s.y); await wait(900);
await page.evaluate(() => document.querySelector('.scene3d').focus());
for (let i = 0; i < 80; i++) {
  const e = await eye();
  const diff = ((+yaw - e.yaw + 540) % 360) - 180;
  if (Math.abs(diff) < 3) break;
  const key = diff > 0 ? 'KeyE' : 'KeyQ';
  await page.keyboard.down(key); await wait(Math.min(400, Math.max(30, Math.abs(diff) * 9))); await page.keyboard.up(key);
  await wait(120);
}
await wait(600);
if (process.env.PITCH) {
  // 빈 벽 쪽을 잡고 아래로 끌면 고개를 든다(위로 끌면 숙인다).
  const b = await clip();
  await page.mouse.move(b.x + b.width / 2, b.y + 60); await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + 60 + Number(process.env.PITCH), { steps: 10 }); await page.mouse.up();
}
await wait(1200);
if (process.env.PLAIN) await page.screenshot({ path: `${OUT}/photo_${tag}_plain.png`, clip: await clip() });
console.log('서 있는 곳:', JSON.stringify(await eye()));
const t0 = Date.now();
console.log('버튼 누름:', await clickText('사진처럼 보기 (실험)'));
let last = '';
for (;;) {
  await wait(1000);
  const text = await legend();
  if (text !== last) { last = text; console.log(`  ${((Date.now() - t0) / 1000).toFixed(0)}초: ${text}`); }
  if (text === null || text.includes('완성') || Date.now() - t0 > 420000) break;
  if (logs.some((l) => l.startsWith('[pageerror]'))) break;
}
await wait(800);
await page.screenshot({ path: `${OUT}/photo_${tag}.png`, clip: await clip() });
console.log('버튼 상태:', await page.evaluate(() => [...document.querySelectorAll('.bar button')].map((b) => b.textContent.trim()).join(' | ')));
await page.evaluate(() => localStorage.removeItem('photo'));
console.log('저장된 배치 그대로:', fs.readFileSync(STATE, 'utf8') === before);
console.log('console:', logs.length ? [...new Set(logs)].slice(0, 12).join('\n') : 'none');
await browser.close();
