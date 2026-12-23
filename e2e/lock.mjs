// 들어가 보기의 가구 잠금 확인. 저장 요청은 가로채서 실제 데이터는 바꾸지 않는다.
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new', args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
const logs = []; let fail = 0, saves = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log(cond ? '  통과:' : '  실패:', name); };
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.setRequestInterception(true);
page.on('request', (r) => {
  if (r.method() !== 'GET' && /\/api\/project/.test(r.url())) { saves++; r.respond({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }
  else r.continue();
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clickText = (l) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(t) && !x.disabled); b?.click(); return Boolean(b); }, l);
const toScreen = (x, y) => page.evaluate((px, py) => {
  const p = new DOMPoint(px, py).matrixTransform(document.querySelector('svg.plan2d').getScreenCTM());
  return { x: p.x, y: p.y };
}, x, y);
const all = () => page.$$eval('.plan2d .placed', (gs) => gs.map((g) => g.getAttribute('aria-label') ?? g.querySelector('title')?.textContent).length + '|' + [...document.querySelectorAll('.plan2d .placed polygon')].map((p) => p.getAttribute('points')).join(';'));
const selected = () => page.evaluate(() => [...document.querySelectorAll('.side section')].find((x) => x.querySelector('h2')?.textContent === '고른 가구')?.querySelector('.count')?.textContent ?? null);
const eye = () => page.evaluate(() => {
  const g = document.querySelector('.plan2d .eye'); if (!g) return null;
  const m = /translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\)/.exec(g.getAttribute('transform'));
  return { x: +m[1], y: +m[2], yaw: +m[3] };
});
const lockBtn = () => page.evaluate(() => { const b = document.querySelector('.bar .lock'); return b ? { text: b.textContent.trim(), pressed: b.getAttribute('aria-pressed') } : null; });
const polyCentre = (w) => page.evaluate((w) => {
  const g = [...document.querySelectorAll('.plan2d .placed')].find((x) => (x.querySelector('title')?.textContent ?? '').includes(w));
  const pts = g.querySelector('polygon').getAttribute('points').trim().split(/\s+/).map((p) => p.split(',').map(Number));
  return { px: pts.reduce((s, p) => s + p[0], 0) / pts.length, py: pts.reduce((s, p) => s + p[1], 0) / pts.length };
}, w);
/** 3D 화면에서 가구가 보이는 곳을 찾아 끈다: 화면을 훑으며 눌렀을 때 가구가 골라지는 점. */
async function dragScene(dx) {
  const b = await (await page.$('.scene3d canvas')).boundingBox();
  const from = { x: b.x + b.width * 0.4, y: b.y + b.height * 0.93 };
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + 10, { steps: 15 }); await wait(150); await page.mouse.up();
  await wait(500);
}

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
await page.waitForSelector('.workspace', { timeout: 30000 });
await wait(1500);
await clickText('2 가구 배치'); await wait(800);
ok('밖에서 볼 때는 자물쇠가 없다', (await lockBtn()) === null);
await clickText('들어가 보기'); await wait(1200);
ok(`들어가면 자물쇠가 있고 처음에는 잠겨 있다 (${JSON.stringify(await lockBtn())})`, (await lockBtn())?.pressed === 'true');

// 책상 바로 앞에 서서 책상을 본다: 화면 가운데 아래쪽이 책상이 되게.
const desk = await polyCentre('책상');
const bed = await polyCentre('침대');
console.log('책상', JSON.stringify(desk), '침대', JSON.stringify(bed));
const stand = await toScreen(desk.px + 230, desk.py + 10);
await page.mouse.click(stand.x, stand.y); await wait(900);
await page.evaluate(() => document.querySelector('.scene3d').focus());
for (let i = 0; i < 60; i++) {
  const e = await eye(); const diff = ((90 - e.yaw + 540) % 360) - 180;
  if (Math.abs(diff) < 4) break;
  const key = diff > 0 ? 'KeyE' : 'KeyQ';
  await page.keyboard.down(key); await wait(Math.min(400, Math.max(40, Math.abs(diff) * 9))); await page.keyboard.up(key); await wait(120);
}
await wait(600);
console.log('서 있는 곳', JSON.stringify(await eye()));
await page.screenshot({ path: `${OUT}/lock_on.png` });

console.log('1) 잠긴 상태');
let before = await all(), e0 = await eye();
await dragScene(160);
ok('3D에서 가구 위를 끌어도 가구가 안 움직인다', (await all()) === before);
ok('가구가 골라지지 않는다', (await selected()) === null);
ok(`대신 고개가 돌아간다 (${e0.yaw.toFixed(0)}° → ${(await eye()).yaw.toFixed(0)}°)`, Math.abs((await eye()).yaw - e0.yaw) > 3);
const onBed = await toScreen(bed.px, bed.py);
await page.mouse.move(onBed.x, onBed.y); await page.mouse.down(); await page.mouse.move(onBed.x - 60, onBed.y - 40, { steps: 10 }); await page.mouse.up(); await wait(400);
ok('평면도에서 가구를 끌어도 안 움직인다', (await all()) === before && (await selected()) === null);

console.log('2) 자물쇠를 풀면');
await page.click('.bar .lock'); await wait(300);
ok(`풀린 표시가 된다 (${JSON.stringify(await lockBtn())})`, (await lockBtn())?.pressed === 'false');
await page.screenshot({ path: `${OUT}/lock_off.png` });
await page.mouse.move(onBed.x, onBed.y); await page.mouse.down(); await page.mouse.move(onBed.x - 60, onBed.y - 40, { steps: 10 }); await page.mouse.up(); await wait(400);
ok('평면도에서 가구가 끌려 움직인다', (await all()) !== before && (await selected()) !== null);
before = await all();
// 3D에서도: 서 있는 방향을 책상 쪽으로 다시 맞추고 끈다.
await page.mouse.click(stand.x, stand.y); await wait(900);
for (let i = 0; i < 60; i++) {
  const e = await eye(); const diff = ((90 - e.yaw + 540) % 360) - 180;
  if (Math.abs(diff) < 4) break;
  await page.evaluate(() => document.querySelector('.scene3d').focus());
  const key = diff > 0 ? 'KeyE' : 'KeyQ';
  await page.keyboard.down(key); await wait(Math.min(400, Math.max(40, Math.abs(diff) * 9))); await page.keyboard.up(key); await wait(120);
}
await page.screenshot({ path: `${OUT}/lock_off2.png` });
const e1 = await eye();
await dragScene(160);
console.log('  끈 뒤: 고른 가구', await selected(), '| 방향', e1.yaw, '→', (await eye()).yaw);
ok('3D에서 가구가 끌려 움직인다', (await all()) !== before);

console.log('3) 다시 잠그면');
await page.click('.bar .lock'); await wait(300);
before = await all();
await page.evaluate(() => document.querySelector('.scene3d').focus());
await page.keyboard.press('Delete'); await page.keyboard.press('ArrowLeft'); await wait(300);
ok('골라 둔 가구가 있어도 Delete·화살표 키로 바뀌지 않는다', (await all()) === before);
await clickText('비스듬히 보기'); await wait(800);
ok('밖으로 나오면 자물쇠가 사라지고 가구를 끌 수 있다', (await lockBtn()) === null);
const b2 = await toScreen(bed.px - 60, bed.py - 40);
await page.mouse.move(b2.x, b2.y); await page.mouse.down(); await page.mouse.move(b2.x + 30, b2.y, { steps: 8 }); await page.mouse.up(); await wait(400);
ok('밖에서는 평면도에서 가구가 움직인다', (await all()) !== before);

console.log(`가로챈 저장 요청 ${saves}번(실제 저장 없음), 실패 ${fail}개`);
console.log('console issues:', logs.length ? logs.join('\n') : 'none');
await browser.close();
