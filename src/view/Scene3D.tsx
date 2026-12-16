import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Analysis, Resolved } from '../recognize/core.js';

interface Props {
  imageUrl: string;
  analysis: Analysis;
  resolved: Resolved;
  /** 이미지 1픽셀이 실제 몇 mm인지 */
  mmPerPx: number;
  view: 'angle' | 'top';
  /** 값이 바뀔 때마다 카메라를 view 위치로 되돌린다(같은 보기 버튼을 다시 눌렀을 때). */
  viewNonce: number;
}

// 평면도에는 높이 정보가 없어서 기본값을 쓴다(미터).
const WALL_H = 2.4, HEAD_H = 2.1, SILL_H = 0.9, LEAF_T = 0.04;

interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  house: THREE.Group;
  radius: number;
}

function fitCamera(stage: Stage, view: 'angle' | 'top') {
  const { camera, controls, radius } = stage;
  const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
  const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
  const dist = (radius / Math.sin(Math.min(vHalf, hHalf))) * 1.02;
  const dir = view === 'top' ? new THREE.Vector3(0, 1, 0.001) : new THREE.Vector3(1, 1.5, 0.75);
  controls.target.set(0, 0.6, 0);
  camera.position.copy(controls.target).addScaledVector(dir.normalize(), dist);
  controls.update();
}

/** 인식 결과를 3D로 세운다: 벽은 상자, 바닥은 평면도 이미지, 문·창은 뚫린 자리 + 윗벽/창턱/유리/문짝. */
export function Scene3D({ imageUrl, analysis, resolved, mmPerPx, view, viewNonce }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const fittedFor = useRef('');

  // 렌더러·카메라는 한 번만 만든다.
  useEffect(() => {
    const host = hostRef.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xe9edf3);
    scene.add(new THREE.HemisphereLight(0xffffff, 0xcfd4dc, 2.0));
    const sun = new THREE.DirectionalLight(0xffffff, 1.1);
    sun.position.set(6, 12, 4);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 500);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.enableDamping = true;
    const house = new THREE.Group();
    scene.add(house);
    const stage: Stage = { renderer, scene, camera, controls, house, radius: 1 };
    stageRef.current = stage;
    host.appendChild(renderer.domElement);

    const resize = () => {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();
    renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

    return () => {
      observer.disconnect();
      renderer.setAnimationLoop(null);
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      stageRef.current = null;
    };
  }, []);

  // 인식 결과나 축척이 바뀌면 집을 다시 짓는다.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const { house } = stage;
    const S = mmPerPx / 1000; // 픽셀 → 미터
    const leafPx = LEAF_T / S;
    const disposables: { dispose(): void }[] = [];

    const material = <T extends THREE.Material>(m: T) => { disposables.push(m); return m; };
    const wallMat = material(new THREE.MeshLambertMaterial({ color: 0xf4f2ee }));
    const glassMat = material(new THREE.MeshLambertMaterial({ color: 0x9cc7e6, transparent: true, opacity: 0.38 }));
    const frameMat = material(new THREE.MeshLambertMaterial({ color: 0x4a5261 }));
    const leafMat = material(new THREE.MeshLambertMaterial({ color: 0xc9c2b6 }));

    const box = (x: number, y: number, w: number, h: number, y0: number, y1: number, mat: THREE.Material) => {
      const geo = new THREE.BoxGeometry(w * S, y1 - y0, h * S);
      disposables.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set((x + w / 2) * S, (y0 + y1) / 2, (y + h / 2) * S);
      house.add(mesh);
    };

    // 바닥: 방(과 문턱)마다 평면도 이미지를 잘라 붙인다.
    const texture = new THREE.TextureLoader().load(imageUrl);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = stage.renderer.capabilities.getMaxAnisotropy();
    disposables.push(texture);
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    const floorRect = (r: { x: number; y: number; w: number; h: number }) => {
      const n = pos.length / 3;
      const x0 = r.x, x1 = r.x + r.w, y0 = r.y, y1 = r.y + r.h;
      pos.push(x0 * S, 0, y0 * S, x1 * S, 0, y0 * S, x1 * S, 0, y1 * S, x0 * S, 0, y1 * S);
      uv.push(
        x0 / analysis.width, 1 - y0 / analysis.height, x1 / analysis.width, 1 - y0 / analysis.height,
        x1 / analysis.width, 1 - y1 / analysis.height, x0 / analysis.width, 1 - y1 / analysis.height,
      );
      idx.push(n, n + 2, n + 1, n, n + 3, n + 2);
    };
    for (const room of resolved.rooms) room.rects.forEach(floorRect);
    resolved.openings.filter((o) => !(o.type === 'window' && o.exterior)).forEach(floorRect);
    const floorGeo = new THREE.BufferGeometry();
    floorGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    floorGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    floorGeo.setIndex(idx);
    disposables.push(floorGeo);
    const floorMat = material(new THREE.MeshBasicMaterial({ map: texture }));
    house.add(new THREE.Mesh(floorGeo, floorMat));

    for (const w of analysis.walls) box(w.x, w.y, w.w, w.h, 0, WALL_H, wallMat);

    for (const o of resolved.openings) {
      box(o.x, o.y, o.w, o.h, HEAD_H, WALL_H, wallMat); // 문·창 위의 벽
      const len = o.dir === 'h' ? o.w : o.h;
      if (o.type === 'window') {
        // 바깥과 닿는 창은 창턱을 두고, 방과 방(발코니) 사이의 창은 바닥까지 내려오는 미서기문으로 본다.
        const sill = o.exterior ? SILL_H : 0;
        if (sill) box(o.x, o.y, o.w, o.h, 0, sill, wallMat);
        if (o.dir === 'h') {
          box(o.x, o.y + o.h / 2 - leafPx / 2, o.w, leafPx, sill, HEAD_H, glassMat);
          box(o.x + o.w / 2 - leafPx, o.y + o.h / 2 - leafPx, leafPx * 2, leafPx * 2, sill, HEAD_H, frameMat);
        } else {
          box(o.x + o.w / 2 - leafPx / 2, o.y, leafPx, o.h, sill, HEAD_H, glassMat);
          box(o.x + o.w / 2 - leafPx, o.y + o.h / 2 - leafPx, leafPx * 2, leafPx * 2, sill, HEAD_H, frameMat);
        }
      } else if (o.hingeEnd !== undefined && o.swingSide !== undefined) {
        // 열리는 방향을 읽어낸 문만 문짝을 세운다(도면대로 90도 열린 상태).
        if (o.dir === 'h') {
          const hx = o.hingeEnd ? o.x + o.w - leafPx : o.x;
          box(hx, o.swingSide > 0 ? o.y + o.h : o.y - len, leafPx, len, 0, HEAD_H, leafMat);
        } else {
          const hy = o.hingeEnd ? o.y + o.h - leafPx : o.y;
          box(o.swingSide > 0 ? o.x + o.w : o.x - len, hy, len, leafPx, 0, HEAD_H, leafMat);
        }
      }
    }

    // 집을 원점 가운데로 옮긴다.
    house.position.set(0, 0, 0);
    const bounds = new THREE.Box3().setFromObject(house);
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    house.position.set(-center.x, 0, -center.z);
    stage.radius = 0.5 * Math.hypot(size.x, size.y, size.z);

    // 다른 평면도이거나 크기가 달라졌을 때만 카메라를 다시 맞춘다(문·창을 고치는 동안에는 시점 유지).
    const key = `${imageUrl}|${mmPerPx}`;
    if (fittedFor.current !== key) {
      fittedFor.current = key;
      fitCamera(stage, view);
    }

    return () => {
      house.clear();
      for (const d of disposables) d.dispose();
    };
    // view는 아래 effect가 맡는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageUrl, analysis, resolved, mmPerPx]);

  useEffect(() => {
    if (stageRef.current) fitCamera(stageRef.current, view);
  }, [view, viewNonce]);

  return <div className="scene3d" ref={hostRef} />;
}
