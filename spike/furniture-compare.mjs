// 실험: 누끼 사진 + 치수 상자 와 Claude 3D 변환을 한 화면에서 비교한다.
// 사용: node furniture-compare.mjs <이름...>   예) node furniture-compare.mjs frame-medium chair desk shelf
//   이름은 furniture-out/<이름>.json (furniture.mjs 결과). 누끼는 PC 안에서 처리하고 사진을 밖으로 보내지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { removeBackground } from '@imgly/background-removal-node';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'furniture-out');
const photoDir = path.join(here, '..', 'samples', 'furniture');

/** 배경을 지우고, 가구가 차지하는 범위만 남기도록 잘라 낸다. */
async function cutout(photoPath, savePath) {
  const t0 = Date.now();
  const blob = await removeBackground(new Blob([fs.readFileSync(photoPath)], { type: 'image/png' }));
  const png = PNG.sync.read(Buffer.from(await blob.arrayBuffer()));
  // 치수 화살표나 표처럼 가구와 떨어져 남은 조각은 버린다: 가장 큰 덩어리와 그 10% 이상인 덩어리만 남긴다.
  const W = png.width, H = png.height;
  const label = new Int32Array(W * H);
  const areas = [0];
  const stack = [];
  for (let i = 0; i < W * H; i++) {
    if (label[i] || png.data[i * 4 + 3] <= 24) continue;
    const id = areas.length; let area = 0;
    label[i] = id; stack.push(i);
    while (stack.length) {
      const p = stack.pop(); area++;
      const x = p % W, y = (p - x) / W;
      for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1]) {
        if (q >= 0 && !label[q] && png.data[q * 4 + 3] > 24) { label[q] = id; stack.push(q); }
      }
    }
    areas.push(area);
  }
  const keepFrom = Math.max(...areas) * 0.1;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let i = 0; i < W * H; i++) {
    if (!label[i] || areas[label[i]] < keepFrom) { png.data[i * 4 + 3] = 0; continue; }
    const x = i % W, y = (i - x) / W;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) throw new Error('가구를 찾지 못했습니다');
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const cropped = new PNG({ width: w, height: h });
  PNG.bitblt(png, cropped, x0, y0, w, h, 0, 0);
  fs.writeFileSync(savePath, PNG.sync.write(cropped));
  return { width: w, height: h, seconds: (Date.now() - t0) / 1000 };
}

const items = [];
for (const name of process.argv.slice(2)) {
  const result = JSON.parse(fs.readFileSync(path.join(outDir, `${name}.json`), 'utf8'));
  const photoPath = path.join(photoDir, result.source[0]);
  const cutPath = path.join(outDir, `${name}.cutout.png`);
  const info = await cutout(photoPath, cutPath);
  console.log(`${name}: 누끼 ${info.width}×${info.height}px · ${info.seconds.toFixed(1)}초`);
  items.push({
    key: name,
    name: result.furniture.name,
    dimensions: result.furniture.dimensions,
    parts: result.furniture.parts,
    model: { seconds: result.seconds, costUsd: result.costUsd },
    cutout: { ...info, url: `data:image/png;base64,${fs.readFileSync(cutPath).toString('base64')}` },
  });
}

const html = fs.readFileSync(path.join(here, 'furniture-compare.template.html'), 'utf8')
  .replace('/*__DATA__*/null', JSON.stringify(items));
fs.writeFileSync(path.join(outDir, 'compare.html'), html);
console.log('결과:', path.join(outDir, 'compare.html'));
