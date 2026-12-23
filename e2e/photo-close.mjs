// 사진처럼 보기: 닫기, 걸으면 자동으로 닫힘, WebGPU가 없을 때 안내(36㎡ 저장본, AI 호출 없음).
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
const { PNG } = createRequire(PKG)('pngjs');
const STATE = STATE36;
const before = fs.readFileSync(STATE, 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log(cond ? '  통과:' : '  실패:', name, extra); };
async function open(noGpu) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--enable-unsafe-webgpu'], defaultViewport: { width: 1600, height: 1000 } });
  const page = await browser.newPage();
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message.slice(0, 300)}`));
  if (noGpu) await page.evaluateOnNewDocument(() => { Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined }); });
  await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
  await page.waitForSelector('.workspace'); await wait(1500);
  await page.evaluate(() => localStorage.setItem('photo', '{"samples":12}'));
  const clickText = (l) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((v) => v.textContent.trim() === t && !v.disabled); b?.click(); return Boolean(b); }, l);
  const traced = () => page.evaluate(() => document.querySelectorAll('.scene3d canvas.traced').length);
  const legend = () => page.evaluate(() => document.querySelector('.pane .legend [role=status], .pane .legend [role=alert]')?.textContent ?? null);
  const done = async () => { for (let i = 0; i < 90; i++) { await wait(1000); if ((await legend())?.includes('완성')) return true; } return false; };
  const centre = async () => {
    const b = await page.evaluate(() => { const r = document.querySelector('.scene3d').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const png = PNG.sync.read(await page.screenshot({ clip: { x: b.x + b.w / 2 - 20, y: b.y + b.h * 0.8, width: 40, height: 40 } }));
    let lo = 255, hi = 0;
    for (let i = 0; i < png.data.length; i += 4) { lo = Math.min(lo, png.data[i + 2]); hi = Math.max(hi, png.data[i + 2]); }
    return { lo, hi };
  };
  return { browser, page, logs, clickText, traced, legend, done, centre };
}

console.log('1) 닫기와 다시 걷기');
{
  const t = await open(false);
  await t.clickText('들어가 보기'); await wait(1500);
  ok('버튼이 있다', await t.clickText('사진처럼 보기 (실험)'));
  ok('계산이 끝난다', await t.done());
  ok('사진 그림판이 한 장 올라와 있다', (await t.traced()) === 1);
  ok('닫기 버튼을 누른다', await t.clickText('사진 닫기'));
  await wait(800);
  ok('닫으면 그림판이 사라진다', (await t.traced()) === 0);
  const c = await t.centre();
  ok('닫으면 평소 화면이 다시 그려진다(빈 화면이 아님)', c.hi - c.lo > 8 || c.lo < 245, JSON.stringify(c));
  ok('안내가 평소 문구로 돌아온다', (await t.legend()) === null);

  await t.clickText('사진처럼 보기 (실험)');
  ok('다시 켜도 계산이 끝난다', await t.done());
  await t.page.evaluate(() => document.querySelector('.scene3d').focus());
  await t.page.keyboard.down('KeyS'); await wait(300); await t.page.keyboard.up('KeyS');
  await wait(800);
  ok('걸으면 사진이 자동으로 닫힌다', (await t.traced()) === 0);
  ok('버튼이 원래 이름으로 돌아온다', await t.page.evaluate(() => [...document.querySelectorAll('.bar button')].some((b) => b.textContent.trim() === '사진처럼 보기 (실험)')));

  await t.clickText('사진처럼 보기 (실험)'); await wait(1500);
  await t.clickText('비스듬히 보기'); await wait(1000);
  ok('계산 중에 밖으로 나가면 그림판이 사라진다', (await t.traced()) === 0);
  await wait(1500);
  ok('그 뒤에도 그림판이 다시 생기지 않는다', (await t.traced()) === 0);
  console.log('  console:', t.logs.length ? [...new Set(t.logs)].slice(0, 6).join('\n') : 'none');
  await t.page.evaluate(() => localStorage.removeItem('photo'));
  await t.browser.close();
}
console.log('2) WebGPU가 없는 브라우저');
{
  const t = await open(true);
  await t.clickText('들어가 보기'); await wait(1500);
  await t.clickText('사진처럼 보기 (실험)'); await wait(1500);
  const text = await t.legend();
  ok('지원하지 않는다는 안내가 보인다', !!text && text.includes('WebGPU'), `(${text})`);
  ok('그림판은 생기지 않는다', (await t.traced()) === 0);
  ok('버튼은 원래 이름으로 남는다', await t.page.evaluate(() => [...document.querySelectorAll('.bar button')].some((b) => b.textContent.trim() === '사진처럼 보기 (실험)')));
  const c = await t.centre();
  ok('평소 화면은 계속 그려진다', c.hi - c.lo > 8 || c.lo < 245, JSON.stringify(c));
  await t.page.evaluate(() => localStorage.removeItem('photo'));
  await t.browser.close();
}
ok('저장된 배치는 그대로다', fs.readFileSync(STATE, 'utf8') === before);
console.log(`\n실패 ${fails}개`);
