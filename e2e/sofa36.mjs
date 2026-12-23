// 36㎡ 거실 왼쪽 벽에 침대 프레임을 놓고(없을 때만), 그 위에 고른 요기보를 올린다(AI를 부르지 않는다).
// 사용: node sofa36.mjs <요기보 이름에 들어 있는 말> <찍을 이름>
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import puppeteer from 'puppeteer-core';
const [word, tag, cx = "266"] = process.argv.slice(2);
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
/** 놓인 가구의 화면 가운데와 평면도 가운데. 이름에 w가 들어간 것(없으면 고른 것). */
const boxOf = (w) => page.evaluate((w) => {
  const g = w ? [...document.querySelectorAll('.plan2d .placed')].find((x) => (x.getAttribute('aria-label') ?? '').includes(w)) : document.querySelector('.plan2d .placed.selected');
  if (!g) return null;
  const poly = g.querySelector('polygon');
  const r = poly.getBoundingClientRect();
  const pts = poly.getAttribute('points').trim().split(/\s+/).map((p) => p.split(',').map(Number));
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, px: pts.reduce((s, p) => s + p[0], 0) / pts.length, py: pts.reduce((s, p) => s + p[1], 0) / pts.length };
}, w);
const side = () => page.evaluate(() => {
  const s = [...document.querySelectorAll('.side section')].find((x) => x.querySelector('h2')?.textContent === '고른 가구');
  return {
    name: s.querySelector('.count')?.textContent,
    issues: [...s.querySelectorAll('[role=status]')].map((e) => e.textContent),
    gaps: [...s.querySelectorAll('.gaps div')].map((e) => e.textContent).join(' | '),
    inputs: [...s.querySelectorAll('.turn input')].map((e) => `${e.getAttribute('aria-label')}=${e.value}`).join(' , '),
    buttons: [...s.querySelectorAll('button')].map((b) => `${b.textContent}${b.disabled ? '(꺼짐)' : ''}`).join(' | '),
  };
});
async function put(w, turns, tx, ty) {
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
}

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
await page.waitForSelector('.workspace', { timeout: 30000 });
await wait(1500);
console.log('열린 평면도:', await page.$eval('.project-pick', (s) => s.selectedOptions[0].textContent));
await clickText('2 가구 배치'); await wait(800);

if (!(await boxOf('침대'))) { await put('침대', 0, 336, 1870); console.log('[침대]', JSON.stringify(await side())); }
const bed = await boxOf('침대');
console.log('침대 가운데(평면도):', bed.px.toFixed(1), bed.py.toFixed(1));

for (let old; (old = await boxOf('요기보'));) {
  await page.mouse.click(old.x, old.y); await wait(300);
  console.log('놓여 있던 요기보 빼기:', (await side()).name, await clickText('방에서 빼기'));
  await wait(400);
}
await put(word, 3, Number(cx), bed.py);
console.log('[올리기 전]', JSON.stringify(await side()));
console.log('올리기 누름:', await clickText('아래 가구 위에 올리기')); await wait(500);
console.log('[올린 뒤]', JSON.stringify(await side()));
console.log('배치 상태:', await page.evaluate(() => {
  const s = [...document.querySelectorAll('.side section')].find((x) => x.querySelector('h2')?.textContent === '배치 상태');
  return [...s.querySelectorAll('p, li')].map((e) => e.textContent).join(' / ');
}));
await wait(1500); // 자동 저장
await page.screenshot({ path: `${OUT}/sofa_${tag}_angle.png` });
await clickText('위에서 보기'); await wait(1000);
await page.screenshot({ path: `${OUT}/sofa_${tag}_top.png` });
console.log('AI 호출:', ai, '| console issues:', logs.length ? logs.join('\n') : 'none');
await browser.close();
