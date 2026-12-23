// 가구 사진의 배경을 지운다(누끼). 이 PC 안에서 처리하고 사진을 밖으로 보내지 않는다.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { removeBackground } from '@imgly/background-removal-node';
import { ROOT, AppError } from './env';

// 모델 파일 위치를 서버를 어디서 켰는지와 상관없이 찾도록 고정한다.
const publicPath = `${pathToFileURL(path.join(ROOT, 'node_modules', '@imgly', 'background-removal-node', 'dist')).href}/`;

const SOLID = 24; // 이보다 투명한 픽셀은 지워진 것으로 본다.

export interface Cutout { png: Buffer; width: number; height: number }

/** 배경을 지우고, 가구에서 떨어진 조각(치수 화살표·표·글자)을 버린 뒤, 가구가 차지하는 범위만 남긴다. */
export async function makeCutout(photoPng: Buffer): Promise<Cutout> {
  const blob = await removeBackground(new Blob([new Uint8Array(photoPng)], { type: 'image/png' }), { publicPath });
  const png = PNG.sync.read(Buffer.from(await blob.arrayBuffer()));
  const W = png.width, H = png.height;

  // 붙어 있는 픽셀끼리 덩어리로 묶는다.
  const label = new Int32Array(W * H);
  const areas = [0];
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (label[i] || png.data[i * 4 + 3] <= SOLID) continue;
    const id = areas.length;
    let area = 0;
    label[i] = id;
    stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      area++;
      const x = p % W, y = (p - x) / W;
      for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1]) {
        if (q >= 0 && !label[q] && png.data[q * 4 + 3] > SOLID) { label[q] = id; stack.push(q); }
      }
    }
    areas.push(area);
  }

  // 가장 큰 덩어리와, 그 10% 이상인 덩어리만 가구로 본다.
  const keepFrom = Math.max(...areas) * 0.1;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let i = 0; i < W * H; i++) {
    if (!label[i] || areas[label[i]] < keepFrom) { png.data[i * 4 + 3] = 0; continue; }
    const x = i % W, y = (i - x) / W;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) throw new AppError(422, 'no_subject', '사진에서 가구를 찾지 못했습니다. 가구가 또렷하게 보이는 사진으로 다시 넣어 주세요.');

  const width = x1 - x0 + 1, height = y1 - y0 + 1;
  const cropped = new PNG({ width, height });
  PNG.bitblt(png, cropped, x0, y0, width, height, 0, 0);
  return { png: PNG.sync.write(cropped), width, height };
}
