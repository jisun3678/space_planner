// 사진처럼 보기에 쓰는 표면 무늬. 내려받지 않고 여기서 직접 그린다.
// 무늬 좌표는 실제 길이(미터)로 매기고, 무늬 한 장의 크기는 texture.repeat로 정한다.
import * as THREE from 'three';

/** 늘 같은 무늬가 나오도록 씨앗이 정해진 난수 */
function seeded(seed: number) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
}

function finish(canvas: HTMLCanvasElement, tileU: number, tileV: number, colour: boolean): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1 / tileU, 1 / tileV); // 좌표가 미터이므로, 무늬 한 장이 tile 미터를 덮는다.
  if (colour) texture.colorSpace = THREE.SRGBColorSpace;
  texture.updateMatrix();
  return texture;
}

function canvasOf(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  return { canvas, ctx: canvas.getContext('2d')! };
}

/** 벽지의 올록볼록한 결(높낮이 그림). 가로세로로 짧은 올이 엇갈린 직물 느낌. 한 장이 40cm. */
export function wallpaperBump(): THREE.CanvasTexture {
  const size = 512, { canvas, ctx } = canvasOf(size, size);
  const rnd = seeded(7);
  ctx.fillStyle = 'rgb(128,128,128)';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * size, y = rnd() * size, len = 6 + rnd() * 16, across = rnd() < 0.5;
    const tone = rnd() < 0.5 ? 255 : 0;
    ctx.fillStyle = `rgba(${tone},${tone},${tone},${0.05 + rnd() * 0.1})`;
    // 가장자리에서 이어지도록 넘치는 부분은 반대쪽에 한 번 더 그린다.
    for (const [ox, oy] of [[0, 0], [-size, 0], [0, -size]]) ctx.fillRect(x + ox, y + oy, across ? len : 1.6, across ? 1.6 : len);
  }
  return finish(canvas, 0.4, 0.4, false);
}

/**
 * 나뭇결(색 그림). 거의 흰 바탕에 결만 살짝 어둡게 그려서, 가구 색에 곱해 쓴다. 결은 가로(U) 방향으로 흐른다.
 * 한 장이 길이 1.2m × 폭 0.3m. mean은 그림의 평균 밝기(색을 곱한 뒤 어두워진 만큼 되돌리는 데 쓴다).
 */
export function woodGrain(): { map: THREE.CanvasTexture; mean: number } {
  const w = 1024, h = 256, { canvas, ctx } = canvasOf(w, h);
  const rnd = seeded(23);
  ctx.fillStyle = 'rgb(240,240,240)';
  ctx.fillRect(0, 0, w, h);
  // 넓고 옅은 띠(나이테가 켜에 따라 달라 보이는 것)
  for (let i = 0; i < 10; i++) {
    const y = rnd() * h, band = 10 + rnd() * 40;
    ctx.fillStyle = `rgba(120,96,70,${0.02 + rnd() * 0.04})`;
    for (const oy of [0, -h]) ctx.fillRect(0, y + oy, w, band);
  }
  // 가는 결: 살짝 물결치며 끝에서 끝까지 이어진다(양 끝의 높이가 같아야 무늬가 이어진다).
  for (let i = 0; i < 110; i++) {
    const y0 = rnd() * h, wave = 2 + rnd() * 7, turns = 1 + Math.floor(rnd() * 2), phase = rnd() * Math.PI * 2;
    ctx.strokeStyle = `rgba(96,72,48,${0.03 + rnd() * 0.08})`;
    ctx.lineWidth = 0.8 + rnd() * 2.2;
    for (const oy of [0, -h, h]) {
      ctx.beginPath();
      for (let x = 0; x <= w; x += 16) {
        const y = y0 + oy + Math.sin((x / w) * Math.PI * 2 * turns + phase) * wave;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
  const { data } = ctx.getImageData(0, 0, w, h);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4 * 13) sum += ((data[i] / 255) ** 2.2);
  return { map: finish(canvas, 1.2, 0.3, true), mean: sum / (data.length / (4 * 13)) };
}

/** 천의 짜임(높낮이 그림). 씨실과 날실이 한 올씩 엇갈린다. 한 장이 2cm(올 굵기 2.5mm). */
export function fabricWeave(): THREE.CanvasTexture {
  const size = 128, threads = 8, cell = size / threads, { canvas, ctx } = canvasOf(size, size);
  for (let i = 0; i < threads; i++) for (let j = 0; j < threads; j++) {
    const over = (i + j) % 2 === 0;
    // 위로 올라온 올은 가운데가 볼록하고, 올 사이 틈은 낮다.
    const g = over ? ctx.createLinearGradient(i * cell, 0, (i + 1) * cell, 0) : ctx.createLinearGradient(0, j * cell, 0, (j + 1) * cell);
    g.addColorStop(0, 'rgb(40,40,40)'); g.addColorStop(0.5, over ? 'rgb(235,235,235)' : 'rgb(170,170,170)'); g.addColorStop(1, 'rgb(40,40,40)');
    ctx.fillStyle = g;
    ctx.fillRect(i * cell, j * cell, cell, cell);
  }
  return finish(canvas, 0.02, 0.02, false);
}

/** 천의 얼룩덜룩한 색(색 그림). 거의 흰 바탕에 아주 옅은 얼룩. 한 장이 60cm. */
export function fabricMottle(): { map: THREE.CanvasTexture; mean: number } {
  const size = 256, { canvas, ctx } = canvasOf(size, size);
  const rnd = seeded(41);
  ctx.fillStyle = 'rgb(242,242,242)';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 260; i++) {
    const x = rnd() * size, y = rnd() * size, r = 8 + rnd() * 28, tone = rnd() < 0.5 ? 255 : 150;
    for (const [ox, oy] of [[0, 0], [-size, 0], [0, -size], [-size, -size]]) {
      const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
      g.addColorStop(0, `rgba(${tone},${tone},${tone},0.03)`); g.addColorStop(1, `rgba(${tone},${tone},${tone},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
    }
  }
  const { data } = ctx.getImageData(0, 0, size, size);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4 * 7) sum += ((data[i] / 255) ** 2.2);
  return { map: finish(canvas, 0.6, 0.6, true), mean: sum / (data.length / (4 * 7)) };
}

const AXES = ['x', 'y', 'z'] as const;

/**
 * 무늬 좌표를 실제 길이(미터)로 다시 매긴다. 면이 향한 방향을 보고, 그 면에 누운 두 축의 좌표를 그대로 쓴다.
 * - scale: 모양의 좌표에 곱해 미터로 만드는 값(물체의 배율).
 * - grain이 true면 면에서 더 긴 쪽이 U가 되게 해서 나뭇결이 판재의 긴 방향으로 흐르게 한다.
 * 원기둥(다리·봉)은 길이 방향을 U로, 둘레를 V로 감는다.
 */
export function projectUv(geometry: THREE.BufferGeometry, scale: THREE.Vector3, grain: boolean) {
  const pos = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
  if (!pos || !normal) return;
  geometry.computeBoundingBox();
  const size = geometry.boundingBox!.getSize(new THREE.Vector3()).multiply(scale);
  const uv = new Float32Array(pos.count * 2);
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const round = geometry.type === 'CylinderGeometry';
  // 푹신한 덩어리는 꼭짓점이 삼각형마다 따로 있다. 한 삼각형의 세 꼭짓점이 같은 면을 고르게 해야 무늬가 늘어지지 않는다.
  const perFace = !geometry.index && geometry.userData.soft === true;
  const m = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).multiply(scale);
    n.fromBufferAttribute(normal, i);
    if (perFace) {
      const first = i - (i % 3);
      n.fromBufferAttribute(normal, first).add(m.fromBufferAttribute(normal, first + 1)).add(m.fromBufferAttribute(normal, first + 2));
    }
    if (round && Math.abs(n.y) < 0.5) {
      uv[i * 2] = p.y;
      uv[i * 2 + 1] = Math.atan2(p.z, p.x) * (size.x / 2);
      continue;
    }
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    const facing = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    let [a, b] = [0, 1, 2].filter((k) => k !== facing);
    if (grain && size[AXES[b]] > size[AXES[a]]) [a, b] = [b, a];
    uv[i * 2] = p[AXES[a]];
    uv[i * 2 + 1] = p[AXES[b]];
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
