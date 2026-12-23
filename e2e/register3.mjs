// 가구 화면에서 사진을 올리고 크기를 넣어 3D를 만든다(가구 한 점당 AI 호출 1~2번).
// 사용: node register3.mjs <사진 파일> <가로> <깊이> <높이> <찍을 이름> [덧붙일 설명] [가구 이름]
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import puppeteer from 'puppeteer-core';
const [file, w, d, h, tag, note = '', rename = ''] = process.argv.slice(2);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new', args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  defaultViewport: { width: 1600, height: 950 },
});
const page = await browser.newPage();
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let ai = 0;
page.on('request', (r) => { if (r.method() === 'POST' && /\/generate$/.test(r.url())) ai++; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const panel = '[role=tabpanel]:not([hidden])';
const cards = () => page.$$eval(`${panel} .furn-card`, (els) => els.map((e) => e.textContent));
const clickText = (label) => page.evaluate((p, l) => {
  const b = [...document.querySelectorAll(`${p} button`)].find((x) => x.textContent.trim() === l);
  if (!b || b.disabled) return false;
  b.click(); return true;
}, panel, label);
const fill = async (label, value) => {
  const handle = await page.evaluateHandle((p, l) =>
    [...document.querySelectorAll(`${p} .field`)].find((f) => f.querySelector('span').textContent.startsWith(l))?.querySelector('input'), panel, label);
  await handle.click({ clickCount: 3 });
  await page.keyboard.press('Backspace');
  await handle.type(value);
};

await page.goto('http://localhost:5173/#furniture', { waitUntil: 'networkidle0' });
await wait(800);
const before = (await cards()).length;
console.log('기존 가구 수:', before);
const input = await page.$(`${panel} input[type=file]`);
await input.uploadFile(file);
await page.waitForFunction((p, n) => document.querySelectorAll(`${p} .furn-card`).length > n, { timeout: 120000 }, panel, before);
await wait(1500);
await page.screenshot({ path: `${OUT}/reg_${tag}_1_cutout.png` });
await fill('가로', w); await fill('깊이', d); await fill('높이', h);
if (note) await fill('덧붙일', note);
const t0 = Date.now();
console.log('3D 만들기 누름:', await clickText('3D 만들기'));
await wait(800);
await page.waitForFunction((p) => ![...document.querySelectorAll(`${p} button`)].some((b) => b.textContent.trim() === '만드는 중'), { timeout: 300000 }, panel);
await wait(2000);
console.log('걸린 시간(초):', ((Date.now() - t0) / 1000).toFixed(1));
console.log('오류 표시:', await page.$eval(`${panel} .error[role=alert]`, (el) => el.textContent).catch(() => '없음'));
console.log('목록:', await cards());
console.log('3D 변환 칸:', await page.$$eval(`${panel} .side section:nth-of-type(2) p`, (els) => els.map((e) => e.textContent)));
await page.screenshot({ path: `${OUT}/reg_${tag}_2_model.png` });
if (rename) { await fill('이름', rename); console.log('이름 저장:', await clickText('저장')); await wait(1200); console.log('목록:', await cards()); }
// 돌려서 뒤쪽과 옆쪽도 본다.
const box = await (await page.$(`${panel} canvas`)).boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
const drag = async (dx, dy) => {
  await page.mouse.move(cx, cy); await page.mouse.down();
  await page.mouse.move(cx + dx, cy + dy, { steps: 12 }); await page.mouse.up(); await wait(900);
};
await drag(330, 0); await page.screenshot({ path: `${OUT}/reg_${tag}_3_turn.png` });
await drag(330, 60); await page.screenshot({ path: `${OUT}/reg_${tag}_4_back.png` });
console.log('AI 호출(3D 만들기 요청):', ai, '| console issues:', logs.length ? logs.join('\n') : 'none');
await browser.close();
