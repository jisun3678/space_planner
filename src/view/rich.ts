// 실감 표현(실험): 구석 음영 + 색감 보정을 거쳐 그리는 길과, 창으로 들어오는 햇빛의 방향.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { Rect } from './cutaway';

interface Window extends Rect { type: string; dir: 'h' | 'v'; exterior: boolean }

const SUN_TURN = 22; // 햇빛을 창 정면에서 옆으로 돌린 각도(도). 정면으로 들면 빛 자국이 반듯해서 어색하다.
const SUN_RISE = 32; // 해의 높이(도)

const inside = (rects: Rect[], x: number, y: number) => rects.some((r) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h);

/**
 * 해가 있는 쪽을 가리키는 방향(길이 1). x·y는 평면도의 오른쪽·아래쪽, up은 위쪽.
 * 바깥으로 난 창들이 가장 많이 향한 쪽에 해를 둔다(창 너비로 가중). 창이 없으면 평면도 아래쪽으로 본다.
 */
export function sunDirection(openings: Window[], rooms: Rect[]): { x: number; y: number; up: number } {
  let ox = 0, oy = 0;
  for (const o of openings) {
    if (o.type !== 'window' || !o.exterior) continue;
    const cx = o.x + o.w / 2, cy = o.y + o.h / 2, probe = 6;
    if (o.dir === 'h') {
      // 가로로 놓인 창: 방이 아래에 있으면 바깥은 위쪽
      const below = inside(rooms, cx, o.y + o.h + probe), above = inside(rooms, cx, o.y - probe);
      if (below !== above) oy += (below ? -1 : 1) * o.w;
    } else {
      const right = inside(rooms, o.x + o.w + probe, cy), left = inside(rooms, o.x - probe, cy);
      if (right !== left) ox += (right ? -1 : 1) * o.h;
    }
  }
  // 가장 많이 향한 쪽 한 방향으로 정한다(대각선으로 섞지 않는다).
  let nx = 0, ny = 1;
  if (Math.abs(ox) > Math.abs(oy)) { nx = Math.sign(ox); ny = 0; } else if (oy !== 0) { nx = 0; ny = Math.sign(oy); }
  const turn = (SUN_TURN * Math.PI) / 180, rise = (SUN_RISE * Math.PI) / 180;
  const x = nx * Math.cos(turn) - ny * Math.sin(turn), y = nx * Math.sin(turn) + ny * Math.cos(turn);
  return { x: x * Math.cos(rise), y: y * Math.cos(rise), up: Math.sin(rise) };
}

/** 창밖 하늘: 위는 옅은 파랑, 지평선은 거의 흰색, 그 아래는 밝은 회색 */
export function skyTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 8; canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#9fc4ee');
  g.addColorStop(0.42, '#cfe2f6');
  g.addColorStop(0.5, '#f3f7fb');
  g.addColorStop(0.53, '#dfe3e6');
  g.addColorStop(1, '#cfd3d6');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 8, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.mapping = THREE.EquirectangularReflectionMapping;
  return texture;
}

/** 구석 음영을 계산할 때만 잠깐 숨길 것들: 비치는 면(유리·그림자 받이), 사진 팻말, 그리고 따로 넘겨준 묶음(거리 표시 등) */
class ShadePass extends GTAOPass {
  skip: THREE.Object3D[] = [];
  render(...args: Parameters<GTAOPass['render']>) {
    const hidden: THREE.Object3D[] = [];
    const hide = (o: THREE.Object3D) => { if (o.visible) { o.visible = false; hidden.push(o); } };
    for (const o of this.skip) hide(o);
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if ((o as THREE.Sprite).isSprite || (mesh.isMesh && (mesh.material as THREE.Material).transparent)) hide(o);
    });
    super.render(...args);
    for (const o of hidden) o.visible = true;
  }
}

export interface RichRender {
  setSize(width: number, height: number, pixelRatio: number): void;
  render(): void;
  dispose(): void;
}

/** 장면을 그린 뒤 구석 음영을 입히고 색감을 보정해 화면에 내보낸다. skip은 음영 계산에서 뺄 묶음. */
export function createRichRender(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, skip: THREE.Object3D[]): RichRender {
  // 중간 그림은 밝기를 넉넉히 담고(색감 보정 전), 가장자리 계단을 줄이도록 여러 번 찍어 섞는다.
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const shade = new ShadePass(scene, camera, 1, 1);
  shade.skip = skip;
  // 반경은 미터. 벽과 바닥이 만나는 구석, 가구 발치가 어두워질 정도로만.
  shade.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.4, thickness: 1.2, distanceFallOff: 1, scale: 1.15, samples: 16 });
  shade.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
  composer.addPass(shade);
  composer.addPass(new OutputPass());
  return {
    setSize(width, height, pixelRatio) { composer.setPixelRatio(pixelRatio); composer.setSize(width, height); },
    render() { composer.render(); },
    dispose() { composer.dispose(); target.dispose(); },
  };
}
