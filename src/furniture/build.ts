// 가구를 three.js 물체로 세운다. 단위는 미터, 바닥 가운데가 원점, 앞이 +z.
// 가구 미리보기와 (다음 단계의) 방 안 배치가 같이 쓴다.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Dims, Finish, Part } from './types';

const M = 0.001; // mm → m

const FINISH: Record<Finish, THREE.MeshStandardMaterialParameters> = {
  matte: { roughness: 0.9, metalness: 0 },
  satin: { roughness: 0.6, metalness: 0 },
  glossy: { roughness: 0.25, metalness: 0 },
  wood: { roughness: 0.7, metalness: 0 },
  fabric: { roughness: 1, metalness: 0 },
  metal: { roughness: 0.35, metalness: 0.9 },
  glass: { roughness: 0.1, metalness: 0, transparent: true, opacity: 0.35 },
};

const smooth = (v: number, from: number, to: number) => {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * 속을 채운 푹신한 덩어리(빈백·쿠션). 크기는 미터.
 * 단면은 둥글고, 한 축이 뚜렷하게 길면 그 축을 따라 자루처럼 길쭉하다.
 * sag(0~1)가 클수록 제 무게로 주저앉아 밑이 납작해지고 아래가 위보다 넓어진다(아래 = 부품의 −y).
 */
export function softGeometry(w: number, h: number, d: number, sag: number): THREE.BufferGeometry {
  const s = Math.min(1, Math.max(0, sag));
  const size = [w, h, d];
  const long = size.indexOf(Math.max(...size));
  const [a, b] = [0, 1, 2].filter((k) => k !== long);
  // 길쭉할수록 끝이 뭉툭한 자루 모양이 되게 긴 축의 지수를 키운다. 비율이 1이면 공에 가깝다.
  const ratio = size[long] / Math.max(size[a], size[b], 1e-6);
  const along = 2.3 + 2.7 * smooth(ratio, 1.2, 2.6);
  const across = 2.3;

  const base = new THREE.IcosahedronGeometry(1, 14);
  base.deleteAttribute('normal');
  base.deleteAttribute('uv');
  const merged = mergeVertices(base, 1e-5);
  base.dispose();
  const pos = merged.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    const dir = [v.x, v.y, v.z];
    // 아래쪽일수록 납작하게: 세로축이 들어가는 쪽의 지수를 키운다.
    const low = s * smooth(-v.y, -0.2, 0.7);
    const nAcross = across + (long === 1 ? 0 : 2.4 * low);
    const nAlong = along + (long === 1 ? 2.4 * low : 0);
    const ring = (Math.abs(dir[a]) ** nAcross + Math.abs(dir[b]) ** nAcross) ** (nAlong / nAcross);
    const t = (ring + Math.abs(dir[long]) ** nAlong) ** (-1 / nAlong);
    // 속이 고르게 차 있지 않아 생기는 완만한 굴곡
    const lump = 1 + (0.012 + 0.022 * s) * (
      Math.sin(4.3 * v.x + 1.3) * Math.sin(3.7 * v.y + 0.5) + 0.6 * Math.sin(7.1 * v.z + 2.1 * v.x) + 0.4 * Math.sin(9.3 * v.y - 5.2 * v.z + 0.8)
    );
    const p = [dir[0] * t * lump, dir[1] * t * lump, dir[2] * t * lump];
    // 아래가 퍼지고 위가 좁아진다.
    const widen = 1 - 0.22 * s * p[1];
    p[0] *= widen; p[2] *= widen;
    // 누운 자루는 속이 한쪽으로 몰린다: 가운데가 살짝 꺼지고 한쪽 끝이 더 도톰해진다(윗면만).
    if (long !== 1 && p[1] > 0) p[1] *= 1 + s * (0.14 * p[long] - 0.12 * Math.cos(Math.PI * p[long]));
    for (let k = 0; k < 3; k++) { out[i * 3 + k] = p[k]; min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
  }
  // 전체 범위가 정확히 주어진 크기가 되게 맞춘다.
  for (let i = 0; i < pos.count; i++) for (let k = 0; k < 3; k++) {
    out[i * 3 + k] = ((out[i * 3 + k] - min[k]) / (max[k] - min[k]) - 0.5) * size[k];
  }
  merged.setAttribute('position', new THREE.BufferAttribute(out, 3));
  merged.computeVertexNormals();
  // 무늬를 입힐 때 삼각형마다 좌표를 따로 매길 수 있게 꼭짓점을 풀어 둔다(둥근 면에서 무늬가 늘어지지 않게).
  const geo = merged.toNonIndexed();
  merged.dispose();
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((geo.getAttribute('position').count) * 2), 2));
  geo.userData.soft = true;
  return geo;
}

export interface Built {
  object: THREE.Group;
  /** 누끼 사진(있을 때). 위에서 내려다볼 때는 숨기는 쪽이 낫다. */
  sprite?: THREE.Sprite;
  dispose(): void;
}

/**
 * 부품 목록을 조립하고, 전체 범위를 실제 치수에 정확히 맞춘다.
 * reflection을 주면 그 주변 반사광을 가구에만 입힌다(장면 전체에 깔면 벽까지 하얗게 뜨는 화면에서 쓴다).
 */
export function buildModel(parts: Part[], dims: Dims, reflection?: { map: THREE.Texture; intensity: number }): Built {
  const trash: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(t: T) => { trash.push(t); return t; };
  const edgeMat = keep(new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.2 }));

  const inner = new THREE.Group();
  for (const p of parts) {
    const s = p.size;
    let geo: THREE.BufferGeometry;
    if (p.shape === 'cylinder') {
      geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 24).scale(s.x * M, s.y * M, s.z * M);
    } else if (p.shape === 'soft') {
      geo = softGeometry(s.x * M, s.y * M, s.z * M, p.sag ?? 0);
    } else if (p.shape === 'rounded_box') {
      const r = Math.max(0, Math.min(p.radius, Math.min(s.x, s.y, s.z) / 2 - 0.5)) * M;
      geo = new RoundedBoxGeometry(s.x * M, s.y * M, s.z * M, 4, r);
    } else {
      geo = new THREE.BoxGeometry(s.x * M, s.y * M, s.z * M);
    }
    keep(geo);
    const mesh = new THREE.Mesh(geo, keep(new THREE.MeshStandardMaterial({
      color: p.color, ...FINISH[p.finish],
      ...(reflection ? { envMap: reflection.map, envMapIntensity: reflection.intensity } : {}),
    })));
    mesh.userData.finish = p.finish; // 사진처럼 보기에서 나무·천 무늬를 입힐 때 쓴다.
    mesh.position.set(p.position.x * M, p.position.y * M, p.position.z * M);
    mesh.rotation.set(
      THREE.MathUtils.degToRad(p.rotation.x), THREE.MathUtils.degToRad(p.rotation.y), THREE.MathUtils.degToRad(p.rotation.z),
    );
    inner.add(mesh);
    if (p.shape === 'box') {
      // 흰 가구도 형태가 읽히도록 모서리를 옅게 긋는다.
      const lines = new THREE.LineSegments(keep(new THREE.EdgesGeometry(geo)), edgeMat);
      lines.position.copy(mesh.position);
      lines.rotation.copy(mesh.rotation);
      inner.add(lines);
    }
  }

  const size = new THREE.Box3().setFromObject(inner).getSize(new THREE.Vector3());
  inner.scale.set(
    (dims.width * M) / Math.max(size.x, 1e-6), (dims.height * M) / Math.max(size.y, 1e-6), (dims.depth * M) / Math.max(size.z, 1e-6),
  );
  const fitted = new THREE.Box3().setFromObject(inner);
  const centre = fitted.getCenter(new THREE.Vector3());
  inner.position.set(-centre.x, -fitted.min.y, -centre.z);

  const object = new THREE.Group();
  object.add(inner);
  return { object, dispose: () => trash.forEach((t) => t.dispose()) };
}

const BOX_COLOUR = 0x2457d6;

/**
 * 누끼 사진 + 치수 상자. 상자가 실제 크기이고, 사진은 그 상자를 비스듬히 봤을 때의 겉보기 크기에 맞춘다.
 * 치수를 아직 모르면 상자 없이 사진만 1m 높이로 세운다.
 */
export function buildCutout(dims: Dims | null, url: string, cutout: { width: number; height: number }): Built {
  const trash: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(t: T) => { trash.push(t); return t; };
  const object = new THREE.Group();

  const texture = keep(new THREE.TextureLoader().load(url));
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: texture, transparent: true, alphaTest: 0.04, depthWrite: false })));

  if (dims) {
    const [w, h, d] = [dims.width * M, dims.height * M, dims.depth * M];
    const geo = keep(new THREE.BoxGeometry(w, h, d));
    const faces = new THREE.Mesh(geo, keep(new THREE.MeshBasicMaterial({ color: BOX_COLOUR, transparent: true, opacity: 0.07, depthWrite: false })));
    const edges = new THREE.LineSegments(
      keep(new THREE.EdgesGeometry(geo)),
      keep(new THREE.LineBasicMaterial({ color: BOX_COLOUR, transparent: true, opacity: 0.75 })),
    );
    faces.position.y = edges.position.y = h / 2;
    const foot = new THREE.Mesh(
      keep(new THREE.PlaneGeometry(w, d)),
      keep(new THREE.MeshBasicMaterial({ color: BOX_COLOUR, transparent: true, opacity: 0.14, depthWrite: false })),
    );
    foot.rotation.x = -Math.PI / 2;
    foot.position.y = 0.002;
    object.add(faces, edges, foot);

    // 상품 사진은 보통 비스듬히 찍힌다.
    const yaw = THREE.MathUtils.degToRad(35), pitch = THREE.MathUtils.degToRad(20);
    const seenW = w * Math.cos(yaw) + d * Math.sin(yaw);
    const seenH = h * Math.cos(pitch) + (w * Math.sin(yaw) + d * Math.cos(yaw)) * Math.sin(pitch);
    const k = Math.min(seenW / cutout.width, seenH / cutout.height);
    sprite.scale.set(cutout.width * k, cutout.height * k, 1);
    sprite.position.y = h / 2;
  } else {
    const k = 1 / Math.max(cutout.width, cutout.height);
    sprite.scale.set(cutout.width * k, cutout.height * k, 1);
    sprite.position.y = (cutout.height * k) / 2;
  }
  object.add(sprite);
  return { object, sprite, dispose: () => trash.forEach((t) => t.dispose()) };
}
