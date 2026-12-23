// 간격 표시와 간격 입력 확인. 저장 요청은 가로채서 실제 데이터는 바꾸지 않는다(AI도 부르지 않는다).
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new', args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
const logs = []; let saves = 0, ai = 0, fail = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log(cond ? '  통과:' : '  실패:', name); };
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.setRequestInterception(true);
page.on('request', (r) => {
  if (r.method() === 'POST' && /\/api\/(classify|fixtures|furniture\/.+\/generate)/.test(r.url())) ai++;
  if (r.method() !== 'GET' && /\/api\/project/.test(r.url())) { saves++; r.respond({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); }
  else r.continue();
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clickText = (l) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(t) && !x.disabled); b?.click(); return Boolean(b); }, l);
const boxOf = (w) => page.evaluate((w) => {
  const g = w ? [...document.querySelectorAll('.plan2d .placed')].find((x) => (x.getAttribute('aria-label') ?? '').includes(w)) : document.querySelector('.plan2d .placed.selected');
  if (!g) return null;
  const poly = g.querySelector('polygon');
  const r = poly.getBoundingClientRect();
  const pts = poly.getAttribute('points').trim().split(/\s+/).map((p) => p.split(',').map(Number));
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, px: pts.reduce((s, p) => s + p[0], 0) / pts.length, py: pts.reduce((s, p) => s + p[1], 0) / pts.length };
}, w);
const gaps = () => page.evaluate(() => [...document.querySelectorAll('.gaps li')].map((li) => ({
  side: li.querySelector('.gap-side').textContent, value: li.querySelector('input')?.value ?? null,
  text: (li.querySelector('.gap-to') ?? li.querySelector('.gap-none')).textContent,
})));
const planLabels = () => page.$$eval('.plan2d .guide text', (t) => t.map((x) => x.textContent));
const labelPx = () => page.$$eval('.plan2d .guide text', (t) => t.map((x) => Math.round(x.getBoundingClientRect().height)));
const pick = async (w) => { const b = await boxOf(w); await page.mouse.click(b.x, b.y); await wait(500); };
const setGap = async (sideName, mm, key = 'Enter') => {
  const input = await page.evaluateHandle((s) => [...document.querySelectorAll('.gaps li')].find((li) => li.querySelector('.gap-side').textContent === s).querySelector('input'), sideName);
  await input.click({ clickCount: 3 }); await page.keyboard.type(String(mm));
  if (key === 'Tab') await page.keyboard.press('Tab'); else await page.keyboard.press(key);
  await wait(400);
};

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
await page.waitForSelector('.workspace', { timeout: 30000 });
await wait(1500);
await clickText('2 가구 배치'); await wait(800);

for (const w of ['냉장고', '책상', '스탠드형', '요기보', '벽걸이', '선반']) {
  await pick(w);
  console.log(`[${w}]`, JSON.stringify(await gaps()), '| 평면도:', (await planLabels()).join(' '));
}

console.log('1) 책상: 표시');
await pick('책상');
const g0 = await gaps(), p0 = await boxOf(null);
ok('네 방향이 모두 나온다', g0.length === 4);
ok('평면도에 mm 단위 숫자가 그려진다', (await planLabels()).length > 0 && (await planLabels()).every((t) => /^[\d,]+mm$/.test(t)));
ok(`평면도 숫자가 화면에서 읽을 만한 크기다 (${(await labelPx()).join(',')}px)`, (await labelPx()).every((h) => h >= 11 && h <= 20));
await page.screenshot({ path: `${OUT}/gaps_desk.png` });

console.log('2) 간격을 숫자로 정하기');
const open = g0.find((g) => g.value !== null && Number(g.value) >= 100) ?? g0.find((g) => g.value !== null);
const was = Number(open.value);
await setGap(open.side, 300);
const g1 = await gaps(), p1 = await boxOf(null);
ok(`${open.side} 간격 ${was} → 300mm (표시 ${g1.find((g) => g.side === open.side).value})`, g1.find((g) => g.side === open.side).value === '300');
ok(`가구가 실제로 옮겨졌다 (${Math.hypot(p1.px - p0.px, p1.py - p0.py).toFixed(1)}px)`, Math.abs(Math.hypot(p1.px - p0.px, p1.py - p0.py) * 4.785 - Math.abs(was - 300)) < 12);
await page.screenshot({ path: `${OUT}/gaps_desk_300.png` });
await setGap(open.side, 'abc');
ok('숫자가 아니면 그대로 둔다', (await gaps()).find((g) => g.side === open.side).value === '300');
await setGap(open.side, was, 'Tab');
const p2 = await boxOf(null);
ok(`칸을 벗어나도 적용된다 (원래 ${was}mm로, 표시 ${(await gaps()).find((g) => g.side === open.side).value})`, Math.hypot(p2.px - p0.px, p2.py - p0.py) < 1.5);

console.log('3) 들어가 보기에서도 팻말');
await pick('냉장고');
await page.screenshot({ path: `${OUT}/gaps_fridge.png` });
await pick('요기보');
await page.screenshot({ path: `${OUT}/gaps_yogibo.png` });

console.log(`가로챈 저장 요청 ${saves}번(실제 저장 없음), AI 호출 ${ai}번, 실패 ${fail}개`);
console.log('console issues:', logs.length ? logs.join('\n') : 'none');
await browser.close();
