// 카메라 쪽 벽 낮추기 확인(36㎡ 저장본 사용, AI를 부르지 않고 배치도 바꾸지 않는다).
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
const { PNG } = createRequire(PKG)('pngjs');
const STATE = STATE36;
const before = fs.readFileSync(STATE, 'utf8');
const state = JSON.parse(before);
const S = state.mmPerPx / 1000;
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
let fails = 0;
const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log(cond ? '  통과:' : '  실패:', name, extra); };
const clickText = (l) => page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === t && !x.disabled); b?.click(); return Boolean(b); }, l);
const shot = (name) => page.screenshot({ path: `${OUT}/cut_${name}.png` });
const box = () => page.evaluate(() => { const r = document.querySelector('.scene3d canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const toggle = () => page.evaluate(() => {
  const l = [...document.querySelectorAll('.bar label')].find((x) => x.textContent.includes('앞쪽 벽 낮추기'));
  return l ? l.querySelector('input').checked : null;
});
const setToggle = async (on) => {
  if ((await toggle()) !== on) await page.evaluate(() => [...document.querySelectorAll('.bar label')].find((x) => x.textContent.includes('앞쪽 벽 낮추기')).querySelector('input').click());
  await wait(900);
};
const selectedName = () => page.evaluate(() => {
  const s = [...document.querySelectorAll('.side section')].find((x) => x.querySelector('h2')?.textContent === '고른 가구');
  return s?.querySelector('.count')?.textContent ?? null;
});
/** 화면의 한 점 둘레 색(평균) */
async function colour(x, y) {
  const png = PNG.sync.read(await page.screenshot({ clip: { x: x - 2, y: y - 2, width: 5, height: 5 } }));
  const sum = [0, 0, 0];
  for (let i = 0; i < png.data.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += png.data[i + k];
  return sum.map((v) => Math.round(v / (png.data.length / 4)));
}
const woody = ([r, g, b]) => r > b + 18 && (r - b) / r > 0.1; // 마루 그림의 누런 빛
/** 화면 전체에서 달라진 점의 비율 */
async function diff(a, b) {
  const pa = PNG.sync.read(a), pb = PNG.sync.read(b);
  let changed = 0;
  for (let i = 0; i < pa.data.length; i += 4) if (Math.abs(pa.data[i] - pb.data[i]) + Math.abs(pa.data[i + 1] - pb.data[i + 1]) + Math.abs(pa.data[i + 2] - pb.data[i + 2]) > 24) changed++;
  return changed / (pa.data.length / 4);
}
const canvasShot = async () => { const b = await box(); return page.screenshot({ clip: { x: b.x, y: b.y, width: b.w, height: b.h } }); };

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle0' });
await page.waitForSelector('.workspace', { timeout: 30000 });
await wait(1800);
console.log('열린 평면도:', await page.$eval('.project-pick', (s) => s.selectedOptions[0].textContent));

// 기본 "비스듬히 보기" 카메라를 화면과 같은 식으로 계산해서, 평면도의 한 점이 화면 어디에 오는지 구한다.
const walls = await page.$$eval('.plan2d .wall', (els) => els.map((e) => ({ x: +e.getAttribute('x'), y: +e.getAttribute('y'), w: +e.getAttribute('width'), h: +e.getAttribute('height') })));
const x0 = Math.min(...walls.map((w) => w.x)), y0 = Math.min(...walls.map((w) => w.y));
const x1 = Math.max(...walls.map((w) => w.x + w.w)), y1 = Math.max(...walls.map((w) => w.y + w.h));
const b0 = await box();
const vHalf = (16 * Math.PI) / 180, aspect = b0.w / b0.h, hHalf = Math.atan(Math.tan(vHalf) * aspect);
const radius = 0.5 * Math.hypot((x1 - x0) * S, 2.4, (y1 - y0) * S);
const dist = (radius / Math.sin(Math.min(vHalf, hHalf))) * 1.02;
const sub = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const n = Math.hypot(...a); return a.map((v) => v / n); };
const target = [0, 0.6, 0], cam = target.map((v, i) => v + unit([1, 1.5, 0.75])[i] * dist);
const f = unit(sub(target, cam)), r = unit(cross(f, [0, 1, 0])), u = cross(r, f);
const screen = (px, py, height) => {
  const v = sub([(px - (x0 + x1) / 2) * S, height, (py - (y0 + y1) / 2) * S], cam);
  const z = dot(v, f);
  return { x: b0.x + ((dot(v, r) / (z * Math.tan(vHalf) * aspect) + 1) / 2) * b0.w, y: b0.y + ((1 - dot(v, u) / (z * Math.tan(vHalf))) / 2) * b0.h };
};

console.log('1) 기본 시점(비스듬히 보기)');
ok('"앞쪽 벽 낮추기"가 있고 켜져 있다', (await toggle()) === true);
const shelf = state.placements.find((p) => Math.abs(p.y - 1512) < 40), desk = state.placements.find((p) => Math.abs(p.y - 1764) < 40);
ok('저장된 책장과 책상이 있다', !!shelf && !!desk);
// 오른쪽 벽에서 50cm 안쪽 바닥(책상과 스탠드 에어컨 사이 빈 자리, 에어컨에 가리지 않는 곳): 벽을 세우면 가려지는 곳
const spot = screen(1146 - 500 / state.mmPerPx, 1935, 0);
const onColour = await colour(spot.x, spot.y);
ok('켜면 오른쪽 벽 바로 안쪽 바닥(마루)이 보인다', woody(onColour), `rgb(${onColour})`);
const onShot = await canvasShot();
await shot('1_on');

await setToggle(false);
const offColour = await colour(spot.x, spot.y);
ok('끄면 그 자리는 벽에 가려진다', !woody(offColour), `rgb(${offColour})`);
const offShot = await canvasShot();
await shot('2_off');
const d1 = await diff(onShot, offShot);
ok('켰을 때와 껐을 때 화면이 많이 다르다', d1 > 0.05, `(달라진 점 ${(d1 * 100).toFixed(1)}%)`);

await setToggle(true);
ok('다시 켜면 바닥이 다시 보인다', woody(await colour(spot.x, spot.y)));

console.log('2) 가구 고르기');
const deskTop = screen(desk.x, desk.y, 0.72);
await page.mouse.click(deskTop.x, deskTop.y);
await wait(500);
ok('낮춘 벽 너머의 책상을 눌러 고를 수 있다', (await selectedName())?.includes('책상'), `(${await selectedName()})`);
await shot('3_selected');
const shelfFront = screen(shelf.x - 30, shelf.y, 1.0);
await page.mouse.click(shelfFront.x, shelfFront.y);
await wait(500);
ok('책장도 눌러 고를 수 있다', (await selectedName())?.includes('수납장'), `(${await selectedName()})`);
// 빈 바닥을 눌러 선택을 푼다.
const empty = screen(500, 1750, 0);
await page.mouse.click(empty.x, empty.y);
await wait(400);
ok('빈 바닥을 누르면 선택이 풀린다', (await selectedName()) === null);

console.log('3) 위에서 보기');
await clickText('위에서 보기'); await wait(1200);
const topOn = await canvasShot();
await shot('4_top');
await setToggle(false);
const topOff = await canvasShot();
const d2 = await diff(topOn, topOff);
ok('위에서 볼 때는 켜나 끄나 같다(낮출 벽이 없다)', d2 < 0.002, `(달라진 점 ${(d2 * 100).toFixed(2)}%)`);
await setToggle(true);

console.log('4) 시점 돌리기');
await clickText('비스듬히 보기'); await wait(1200);
const b = await box();
// 집 바깥 빈 곳을 끌어 반대쪽으로 돈다.
await page.mouse.move(b.x + 40, b.y + 40); await page.mouse.down();
await page.mouse.move(b.x + 40 + 640, b.y + 40, { steps: 30 }); await page.mouse.up();
await wait(1500);
await shot('5_turned');
const turned = await canvasShot();
ok('시점을 돌리면 화면이 바뀐다', (await diff(onShot, turned)) > 0.05);

console.log('5) 들어가 보기');
await clickText('들어가 보기'); await wait(1500);
ok('사람 시점에서는 체크 상자가 없다', (await toggle()) === null);
await shot('6_walk');
// 사람 시점 화면 위쪽 가운데는 벽이나 천장(누런 마루가 아님)이어야 한다.
const bw = await box();
const up = await colour(bw.x + bw.w / 2, bw.y + bw.h * 0.2);
ok('사람 시점에서는 벽이 다 서 있다(위쪽이 벽·천장 색)', !woody(up) && Math.min(...up) > 150, `rgb(${up})`);
await clickText('비스듬히 보기'); await wait(1500);
ok('밖으로 나오면 체크 상자가 다시 보이고 켜져 있다', (await toggle()) === true);
// 나온 뒤의 시점은 기본 시점과 달라서 한 점의 색으로는 볼 수 없다. 벽 낮추기를 껐다 켜서 보이는 마루 넓이를 견준다.
const floorShare = async () => {
  const png = PNG.sync.read(await canvasShot());
  let n = 0;
  for (let i = 0; i < png.data.length; i += 4) if (woody([png.data[i], png.data[i + 1], png.data[i + 2]])) n++;
  return n / (png.data.length / 4);
};
const lowShare = await floorShare();
await setToggle(false);
const highShare = await floorShare();
await setToggle(true);
ok('밖으로 나오면 벽이 다시 낮아진다', lowShare > highShare * 1.15, `(보이는 마루 ${(lowShare * 100).toFixed(1)}% > 벽을 세우면 ${(highShare * 100).toFixed(1)}%)`);
await shot('7_back');

await wait(1200);
ok('저장된 배치는 그대로다', fs.readFileSync(STATE, 'utf8') === before);
console.log(`\n실패 ${fails}개 | AI 호출: ${ai} | console issues: ${logs.length ? logs.join('\n') : 'none'}`);
await browser.close();
