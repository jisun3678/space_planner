import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--enable-unsafe-webgpu'], defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clickText = (l) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((v) => v.textContent.trim() === t && !v.disabled); b?.click(); return Boolean(b); }, l);
await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
await page.waitForSelector('.workspace'); await wait(1500);
await page.evaluate(() => localStorage.setItem('photo', '{"samples":8}'));
await clickText('들어가 보기'); await wait(1500);
await clickText('사진처럼 보기 (실험)'); await wait(6000);
console.log(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.scene3d canvas')].map((c) => {
  const r = c.getBoundingClientRect(), s = getComputedStyle(c);
  return { cls: c.className, attr: [c.width, c.height], rect: [r.x, r.y, r.width, r.height].map(Math.round), style: c.getAttribute('style'), pos: s.position, h: s.height, w: s.width };
})), null, 1));
console.log(JSON.stringify(await page.evaluate(() => { const r = document.querySelector('.scene3d').getBoundingClientRect(); return [r.width, r.height]; })));
await page.evaluate(() => localStorage.removeItem('photo'));
await browser.close();
