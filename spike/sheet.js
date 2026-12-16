'use strict';
// 사용법: node sheet.js <평면도.png> <출력.html>
// 벽이 끊긴 후보 구간마다 번호를 붙여 한 장에 모은다. 이 한 장을 이미지 판독 AI에게 보여 주고
// "번호별로 문 / 창 / 통로 / 아님"을 답하게 하는 것이 판별 단계다.
const fs = require('fs');
const { PNG } = require('pngjs');
const { recognize } = require('./recognize.js');

const [file, out] = process.argv.slice(2);
const png = PNG.sync.read(fs.readFileSync(file));
const plan = recognize(png);
const url = 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
const W = plan.width, H = plan.height;
const stroke = Math.max(2, Math.round(W / 500));

const boxes = plan.candidates.map((o) =>
  `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="none" stroke="#e6007e" stroke-width="${stroke}"/>` +
  `<text x="${o.x + o.w / 2}" y="${o.y + o.h / 2}" font-size="${Math.round(W / 45)}" text-anchor="middle" dominant-baseline="central" fill="#e6007e" stroke="#fff" stroke-width="${stroke * 2}" paint-order="stroke" font-weight="700">${o.index}</text>`
).join('');

const crops = plan.candidates.map((o) => {
  const m = Math.max(o.w, o.h) * 0.9 + 30;
  const cx = o.x + o.w / 2, cy = o.y + o.h / 2, half = Math.max(o.w, o.h) / 2 + m;
  return `<figure><svg viewBox="${cx - half} ${cy - half} ${half * 2} ${half * 2}">
    <image href="${url}" width="${W}" height="${H}"/>
    <rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="none" stroke="#e6007e" stroke-width="${half / 60}"/>
  </svg><figcaption>#${o.index}</figcaption></figure>`;
}).join('');

fs.writeFileSync(out, `<!DOCTYPE html><html lang="ko"><meta charset="utf-8"><title>후보 구간</title>
<style>
  body { margin: 0; padding: 16px; font: 700 20px -apple-system, sans-serif; background: #fff; display: flex; gap: 16px; align-items: flex-start; }
  .whole { flex: 0 0 760px; }
  .whole svg { width: 100%; height: auto; display: block; border: 1px solid #ccc; }
  .grid { display: grid; grid-template-columns: repeat(6, 150px); gap: 10px; }
  figure { margin: 0; }
  figure svg { width: 150px; height: 150px; display: block; border: 1px solid #ccc; }
  figcaption { text-align: center; }
</style>
<div class="whole"><svg viewBox="0 0 ${W} ${H}"><image href="${url}" width="${W}" height="${H}"/>${boxes}</svg></div>
<div class="grid">${crops}</div></html>`);
console.log(`후보 ${plan.candidates.length}개 → ${out}`);
