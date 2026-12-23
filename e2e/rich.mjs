// 실감 표현(실험) 전후 비교 화면을 찍는다(36㎡ 저장본, AI를 부르지 않고 배치도 바꾸지 않는다).
// 사용: node rich.mjs [붙일 이름]
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
const tag = process.argv[2] ?? 'a';
const STATE = STATE36;
const before = fs.readFileSync(STATE, 'utf8');
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new', args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clickText = (l) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === t && !x.disabled); b?.click(); return Boolean(b); }, l);
const setRich = async (on) => {
  await page.evaluate((want) => {
    const input = [...document.querySelectorAll('.bar label')].find((x) => x.textContent.includes('실감 표현')).querySelector('input');
    if (input.checked !== want) input.click();
  }, on);
  await wait(2500);
};
const toScreen = (x, y) => page.evaluate((px, py) => {
  const p = new DOMPoint(px, py).matrixTransform(document.querySelector('svg.plan2d').getScreenCTM());
  return { x: p.x, y: p.y };
}, x, y);
const eye = () => page.evaluate(() => {
  const g = document.querySelector('.plan2d .eye'); if (!g) return null;
  const m = /translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\)/.exec(g.getAttribute('transform'));
  return { x: +m[1], y: +m[2], yaw: +m[3] };
});
const canvasShot = async (name) => {
  const r = await page.evaluate(() => { const b = document.querySelector('.scene3d canvas').getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
  await page.screenshot({ path: `${OUT}/rich_${tag}_${name}.png`, clip: r });
};
async function standLook(px, py, yaw) {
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
    await wait(150);
  }
  await wait(1200);
}

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
await page.waitForSelector('.workspace', { timeout: 30000 });
await wait(1800);
console.log('열린 평면도:', await page.$eval('.project-pick', (s) => s.selectedOptions[0].textContent));

await canvasShot('angle_plain');
await setRich(true);
await canvasShot('angle_rich');
await setRich(false);

await clickText('들어가 보기'); await wait(1500);
const spots = [['desk', 430, 1800, 272], ['window', 640, 1520, 20], ['kitchen', 700, 1900, 150]];
for (const [name, x, y, yaw] of spots) {
  await standLook(x, y, yaw);
  await setRich(false);
  await canvasShot(`${name}_plain`);
  await setRich(true);
  await canvasShot(`${name}_rich`);
  console.log(name, JSON.stringify(await eye()));
  await setRich(false);
}
await wait(1200);
console.log('저장된 배치 그대로:', fs.readFileSync(STATE, 'utf8') === before, '| console issues:', logs.length ? logs.join('\n') : 'none');
await browser.close();
