// 사진의 색을 잰다: 벽·천장·바닥·햇빛 자리의 평균 색. 사용: node tone.mjs <png>...
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const { PNG } = createRequire(PKG)('pngjs');
const spots = { 벽: [400, 300], 천장: [330, 60], 바닥: [300, 660], 햇빛: [470, 745], 책상: [340, 500] };
for (const file of process.argv.slice(2)) {
  const png = PNG.sync.read(fs.readFileSync(file));
  const at = (x, y) => { const s = [0, 0, 0]; let n = 0; for (let dx = -6; dx <= 6; dx++) for (let dy = -6; dy <= 6; dy++) { const i = ((y + dy) * png.width + x + dx) * 4; for (let k = 0; k < 3; k++) s[k] += png.data[i + k]; n++; } return s.map((v) => Math.round(v / n)); };
  console.log(file.split('/').pop(), Object.entries(spots).map(([k, [x, y]]) => { const c = at(x, y); return `${k} ${c.join(',')} (파랑/빨강 ${(c[2] / c[0]).toFixed(2)})`; }).join(' | '));
}
