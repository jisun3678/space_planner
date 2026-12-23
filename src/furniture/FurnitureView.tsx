import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildCutout, buildModel, type Built } from './build';
import type { Furniture } from './types';

interface Props {
  item: Furniture;
  /** model: 3D 모델, cutout: 누끼 사진 + 치수 상자 */
  mode: 'model' | 'cutout';
  cutoutUrl: string;
}

interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  holder: THREE.Group;
  built: Built | null;
}

/** 가구 한 점을 돌려 볼 수 있는 미리보기. 바닥 눈금은 0.5m 간격, 빨간 화살표가 앞쪽. */
export function FurnitureView({ item, mode, cutoutUrl }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const fittedFor = useRef('');

  useEffect(() => {
    const host = hostRef.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdde2e9);
    // 금속·유광 면이 검게 죽지 않도록 주변 반사광을 깐다.
    const pmrem = new THREE.PMREMGenerator(renderer);
    const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    scene.environment = environment;
    scene.environmentIntensity = 0.5;
    const sun = new THREE.DirectionalLight(0xffffff, 1.1);
    sun.position.set(2.5, 4, 3);
    const fill = new THREE.DirectionalLight(0xffffff, 0.45);
    fill.position.set(-3, 2, -2.5);
    const grid = new THREE.GridHelper(6, 12, 0x9aa3ad, 0xc3cad3);
    const holder = new THREE.Group();
    scene.add(sun, fill, grid, holder);

    const camera = new THREE.PerspectiveCamera(32, 1, 0.02, 100);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.maxPolarAngle = Math.PI / 2 - 0.02;
    controls.enableDamping = true;
    const stage: Stage = { renderer, scene, camera, controls, holder, built: null };
    stageRef.current = stage;
    fittedFor.current = ''; // 카메라를 새로 만들었으니 시점도 다시 맞춰야 한다.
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
    renderer.setAnimationLoop(() => {
      controls.update();
      // 누끼 사진은 옆에서 찍은 그림이라, 위에서 내려다볼 때는 숨기고 바닥 자리만 남긴다.
      const sprite = stage.built?.sprite;
      if (sprite) sprite.visible = controls.getPolarAngle() > 0.45;
      renderer.render(scene, camera);
    });

    return () => {
      observer.disconnect();
      renderer.setAnimationLoop(null);
      controls.dispose();
      grid.geometry.dispose();
      (grid.material as THREE.Material).dispose();
      environment.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      stageRef.current = null;
    };
  }, []);

  const { dims, model } = item;
  const dimsKey = dims ? `${dims.width}x${dims.depth}x${dims.height}` : 'none';

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const built = mode === 'model' && model && dims
      ? buildModel(model.parts, dims)
      : buildCutout(dims, cutoutUrl, item.cutout);
    stage.built = built;
    stage.holder.add(built.object);

    // 앞쪽 화살표: 치수를 알 때만 뜻이 있다.
    let arrow: THREE.ArrowHelper | null = null;
    if (dims) {
      arrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0.005, dims.depth / 2000 + 0.08), 0.3, 0xd83a34, 0.1, 0.07,
      );
      stage.holder.add(arrow);
    }

    // 다른 가구이거나 크기·표시 방식이 달라졌을 때만 시점을 다시 맞춘다.
    const key = `${item.id}|${mode}|${dimsKey}`;
    if (fittedFor.current !== key) {
      fittedFor.current = key;
      const [w, h, d] = dims ? [dims.width / 1000, dims.height / 1000, dims.depth / 1000] : [1, 1, 0.2];
      const radius = Math.hypot(w, h, d) / 2 + 0.25;
      const { camera, controls } = stage;
      const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
      const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
      controls.target.set(0, h / 2, 0);
      camera.position.copy(controls.target)
        .addScaledVector(new THREE.Vector3(0.75, 0.55, 1).normalize(), radius / Math.sin(Math.min(vHalf, hHalf)));
      controls.update();
    }

    return () => {
      stage.holder.clear();
      stage.built = null;
      built.dispose();
      arrow?.dispose();
    };
    // dims는 dimsKey로, cutout 크기는 가구마다 고정이라 id로 충분하다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, mode, model, dimsKey, cutoutUrl]);

  return <div className="scene3d" ref={hostRef} />;
}
