// 36㎡에 냉장고·스탠드 에어컨·벽걸이 에어컨을 놓는다(AI를 부르지 않는다). 이미 놓여 있으면 건너뛴다.
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new', args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let ai = 0;
page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/(classify|fixtures|furniture\/.+\/generate)/.test(r.url())) ai++; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clickText = (l) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(t) && !x.disabled); b?.click(); return Boolean(b); }, l);
const toScreen = (x, y) => page.evaluate((px, py) => {
  const p = new DOMPoint(px, py).matrixTransform(document.querySelector('svg.plan2d').getScreenCTM());
  return { x: p.x, y: p.y };
}, x, y);
const boxOf = (w) => page.evaluate((w) => {
  const g = w ? [...document.querySelectorAll('.plan2d .placed')].find((x) => (x.getAttribute('aria-label') ?? '').includes(w)) : document.querySelector('.plan2d .placed.selected');
  if (!g) return null;
  const r = g.querySelector('polygon').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, w);
const side = () => page.evaluate(() => {
  const s = [...document.querySelectorAll('.side section')].find((x) => x.querySelector('h2')?.textContent === '고른 가구');
  return {
    name: s.querySelector('.count')?.textContent,
    issues: [...s.querySelectorAll('[role=status]')].map((e) => e.textContent),
    gaps: [...s.querySelectorAll('.gaps div')].map((e) => e.textContent).join(' | '),
    inputs: [...s.querySelectorAll('.turn input')].map((e) => `${e.getAttribute('aria-label')}=${e.value}`).join(' , '),
  };
});
async function put(w, turns, tx, ty, lift) {
  if (await boxOf(w)) { console.log(`[${w}] 이미 놓여 있음`); return; }
  console.log(`[${w}] 놓기:`, await page.evaluate((w) => {
    const b = [...document.querySelectorAll('.tray .furn-card')].find((x) => x.textContent.includes(w));
    b?.click(); return Boolean(b);
  }, w));
  await wait(500);
  for (let i = 0; i < turns; i++) { await clickText('90° 돌리기'); await wait(200); }
  const from = await boxOf(null), to = await toScreen(tx, ty);
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 25 }); await wait(200); await page.mouse.up();
  await wait(500);
  if (lift) {
    const input = await page.$('.side input[aria-label="바닥에서 띄운 높이(mm)"]');
    await input.click({ clickCount: 3 }); await page.keyboard.press('Backspace'); await input.type(String(lift));
    await wait(400);
  }
  console.log(`[${w}]`, JSON.stringify(await side()));
}

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
await page.waitForSelector('.workspace', { timeout: 30000 });
await wait(1500);
console.log('열린 평면도:', await page.$eval('.project-pick', (s) => s.selectedOptions[0].textContent));

// 냉장고를 놓을 자리(평면도의 냉장고장)는 장애물에서 뺀다.
await clickText('1 인식 확인'); await wait(800);
console.log('냉장고장 장애물 끄기:', await page.evaluate(() => {
  const li = [...document.querySelectorAll('.fixture-list li')].find((x) => x.textContent.includes('냉장고장'));
  const box = li?.querySelector('input[type=checkbox]');
  if (!box) return '못 찾음';
  if (box.checked) { box.click(); return '껐음'; }
  return '이미 꺼져 있음';
}));
await wait(400);
console.log('붙박이:', await page.$eval('.side .count', (e) => e.textContent).catch(() => ''), '|', await page.$$eval('.fixture-list li', (l) => l.map((x) => `${x.querySelector('input').checked ? '●' : '○'}${x.querySelector('span').textContent}`).join(' ')));
await clickText('2 가구 배치'); await wait(800);

await put('냉장고', 3, 287, 1227);
await put('스탠드', 2, 1108, 2055);
await put('벽걸이', 1, 1127, 575, 1950);

console.log('배치 상태:', await page.evaluate(() => {
  const s = [...document.querySelectorAll('.side section')].find((x) => x.querySelector('h2')?.textContent === '배치 상태');
  return [...s.querySelectorAll('p, li')].map((e) => e.textContent).join(' / ');
}));
await page.mouse.click(30, 500); await wait(1500); // 자동 저장
await clickText('비스듬히 보기'); await wait(1000);
await page.screenshot({ path: `${OUT}/appl_angle.png` });
await clickText('위에서 보기'); await wait(1000);
await page.screenshot({ path: `${OUT}/appl_top.png` });
console.log('AI 호출:', ai, '| console issues:', logs.length ? logs.join('\n') : 'none');
await browser.close();
