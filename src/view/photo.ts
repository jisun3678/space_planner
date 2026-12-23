// 사진처럼 보기(실험): 지금 보는 장면을 빛이 벽·바닥에 되비치는 것까지 계산해서 그린다.
// WebGPU가 있어야 하고, 평소 화면(WebGL)과는 별도의 그림판을 그 위에 올려서 그린다.
import * as THREE from 'three';
import { fabricMottle, fabricWeave, projectUv, wallpaperBump, woodGrain } from './surfaces';

export interface PhotoJob { stop(): void }

export interface PhotoOptions {
  /** 그림을 올릴 자리(3D 화면) */
  host: HTMLElement;
  /** 그릴 것들: 집과 가구. 지금 보이는 것만 가져간다. */
  sources: THREE.Object3D[];
  camera: THREE.PerspectiveCamera;
  /** 해가 있는 쪽(길이 1) */
  sun: THREE.Vector3;
  /** 천장 매입등의 자리와 등 하나가 맡는 바닥 넓이(㎡) */
  lamps: { at: THREE.Vector3; share: number }[];
  onProgress(text: string, state: 'working' | 'done'): void;
}

/** 실험하면서 바꿔 보는 값들. 브라우저 저장소의 'photo' 항목(JSON)으로 덮어쓸 수 있다. */
const DEFAULTS = {
  samples: 150, // 점마다 빛을 따라가 보는 횟수. 많을수록 잡음이 줄고 오래 걸린다.
  denoise: true, // 계산이 끝난 뒤 남은 잡음을 지운다(Open Image Denoise).
  bounces: 8, // 빛이 되비치는 횟수
  exposure: 1.7, // 전체 밝기
  sky: 2.5, // 하늘빛
  sun: 4, // 햇빛. 세게 하면 햇빛 든 자리가 하얗게 날아간다.
  lamp: 0.2, // 천장 조명(바닥 1㎡에 드는 빛의 양)
  scale: 1, // 화면 크기 대비 계산 크기
  budget: 2_000_000, // 한 화면(프레임)마다 계산하는 양. 클수록 빨리 끝나지만 그동안 화면이 굼뜨다.
  tone: 'aces', // 밝기를 화면에 옮기는 방식: 'aces' | 'agx' | 'neutral'
  lampTint: '#fffaf4', // 천장 조명의 색. 누런 전구색으로 하면 흰 벽이 베이지색으로 보인다.
  sunTint: '#fff6ea', // 햇빛의 색
  textures: true, // 벽지 결, 마루 이음매, 가구의 나뭇결·천 짜임
  force: '', // 시험용: 'wood'나 'fabric'을 넣으면 모든 가구 부품을 그 마감으로 그린다.
  tint: '', // 시험용: force와 함께 쓰면 가구 색도 이 색(#rrggbb)으로 바꾼다.
};

function settings(): typeof DEFAULTS {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('photo') ?? '{}') }; } catch { return DEFAULTS; }
}

const LAMP_GLOW_R = 0.08; // 매입등에서 빛이 나오는 원의 반지름(미터). 둘레의 흰 테는 평소 화면의 원판이 맡는다.

/** 잡음 제거 모델의 가중치(Intel Open Image Denoise, Apache-2.0). public/oidn/에 둔다. */
const WEIGHTS_URL = '/oidn/rt_hdr_alb_nrm.tza';

const shown = (o: THREE.Object3D) => { for (let n: THREE.Object3D | null = o; n; n = n.parent) if (!n.visible) return false; return true; };

/** 표면 무늬 한 벌. 사진 한 장을 그릴 때 만들고, 닫을 때 치운다. */
function makeLooks() {
  const looks = { wallpaper: wallpaperBump(), wood: woodGrain(), weave: fabricWeave(), mottle: fabricMottle() };
  const all = [looks.wallpaper, looks.wood.map, looks.weave, looks.mottle.map];
  for (const t of all) t.updateMatrix();
  return { ...looks, dispose: () => all.forEach((t) => t.dispose()) };
}
type Looks = ReturnType<typeof makeLooks>;

/** 무늬 좌표를 다시 매기는 방식: world는 집에 붙은 면(벽·천장)이라 집 전체에서 무늬가 이어지게, local은 가구 부품마다. */
type Wrap = null | { space: 'world' | 'local'; grain: boolean };

/** 무늬(거의 흰 바탕)를 곱해도 원래 색의 밝기가 유지되도록 색을 그만큼 밝힌다. */
function lift(colour: THREE.Color, mean: number) {
  colour.setRGB(Math.min(1, colour.r / mean), Math.min(1, colour.g / mean), Math.min(1, colour.b / mean));
}

/** 평소 화면용 재질을 빛 계산용 재질로 바꾼다. 그리지 않을 것은 null. */
function convert(mesh: THREE.Mesh, looks: Looks | null, force: string, tint: string): { material: THREE.MeshStandardMaterial; wrap: Wrap } | null {
  const m = mesh.material as THREE.Material & { color?: THREE.Color; map?: THREE.Texture | null };
  if ((m as THREE.ShadowMaterial).isShadowMaterial) return null; // 그림자 받이: 그림자는 계산으로 생긴다.
  if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
    // 가구 부품: 색과 거칠기를 그대로 쓰고, 나무와 천은 무늬를 입힌다.
    let from = m as THREE.MeshStandardMaterial;
    const kind = force || (mesh.userData.finish as string | undefined);
    if (force && tint) { from = from.clone(); from.color.set(tint); }
    if (looks && kind === 'fabric' && !from.transparent) {
      const cloth = new THREE.MeshPhysicalMaterial({
        color: from.color, roughness: 1, metalness: 0, side: THREE.DoubleSide,
        map: looks.mottle.map, bumpMap: looks.weave, bumpScale: 0.0006,
        sheen: 0.7, sheenRoughness: 0.6, sheenColor: from.color.clone().lerp(new THREE.Color(1, 1, 1), 0.5),
      });
      lift(cloth.color, looks.mottle.mean);
      return { material: cloth, wrap: { space: 'local', grain: false } };
    }
    const copy = from.clone();
    copy.envMap = null;
    copy.side = THREE.DoubleSide;
    if (looks && kind === 'wood' && !from.transparent) {
      copy.map = looks.wood.map;
      copy.bumpMap = looks.wood.map; // 결을 따라 아주 얕게 팬다.
      copy.bumpScale = 0.00015;
      copy.roughness = 0.55;
      lift(copy.color, looks.wood.mean);
      return { material: copy, wrap: { space: 'local', grain: true } };
    }
    return { material: copy, wrap: null };
  }
  const basic = (m as THREE.MeshBasicMaterial).isMeshBasicMaterial;
  if (m.transparent && basic) return null; // 누끼 사진 가구의 치수 상자 같은 표시용 면
  const out = new THREE.MeshStandardMaterial({ color: m.color ?? 0xffffff, map: m.map ?? null, roughness: 0.92, metalness: 0, side: THREE.DoubleSide });
  if (m.transparent) {
    // 유리: 거의 비치게 하고 매끈하게.
    out.transparent = true;
    out.opacity = 0.1;
    out.roughness = 0.05;
    out.color.set(0xeaf3f8);
  } else if (mesh.userData.floor) {
    out.roughness = 0.38; // 마루·타일은 살짝 비친다.
    if (looks && out.map) {
      // 바닥 그림의 어두운 이음매·줄눈을 그대로 높낮이로 써서 널과 타일 사이가 얕게 패어 보이게 한다.
      out.bumpMap = out.map;
      out.bumpScale = 0.0012;
    }
  } else if (m.userData.surface === 'trim') {
    out.roughness = 0.5; // 걸레받이·문틀·창틀: 은은한 광택의 흰 도장
  } else if (looks && (m.userData.surface === 'wall' || m.userData.surface === 'ceiling')) {
    out.bumpMap = looks.wallpaper;
    out.bumpScale = 0.0004;
    return { material: out, wrap: { space: 'world', grain: false } };
  }
  return { material: out, wrap: null };
}

export async function startPhoto(o: PhotoOptions): Promise<PhotoJob> {
  if (!(navigator as { gpu?: unknown }).gpu) throw new Error('이 브라우저는 WebGPU를 지원하지 않아 사진처럼 보기를 쓸 수 없습니다.');
  const cfg = settings();
  o.onProgress('준비하는 중', 'working');
  const [{ WebGPURenderer }, { WebGPUPathTracer, OIDNDenoiser }, { GradientEquirectTexture }, { initUNetFromURL }] = await Promise.all([
    import('three/webgpu'), import('three-gpu-pathtracer/webgpu'), import('three-gpu-pathtracer'), import('oidn-webgpu'),
  ]);

  const trash: { dispose(): void }[] = [];
  const renderer = new WebGPURenderer({ antialias: false });
  await renderer.init();
  if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) {
    renderer.dispose();
    throw new Error('이 브라우저에서는 WebGPU를 켤 수 없어 사진처럼 보기를 쓸 수 없습니다.');
  }
  renderer.toneMapping = cfg.tone === 'agx' ? THREE.AgXToneMapping : cfg.tone === 'neutral' ? THREE.NeutralToneMapping : THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = cfg.exposure;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(o.host.clientWidth, o.host.clientHeight, false);
  const canvas = renderer.domElement;
  canvas.className = 'traced';
  o.host.appendChild(canvas);

  // 장면: 지금 보이는 집과 가구를 그대로 옮긴다(모양은 복사해서, 평소 화면의 것을 건드리지 않는다).
  const scene = new THREE.Scene();
  const looks = cfg.textures ? makeLooks() : null;
  if (looks) trash.push(looks);
  const unit = new THREE.Vector3(1, 1, 1);
  for (const source of o.sources) {
    source.updateWorldMatrix(true, true);
    source.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh || !shown(mesh)) return;
      const made = convert(mesh, looks, cfg.force, cfg.tint);
      if (!made) return;
      const { material, wrap } = made;
      const geometry = mesh.geometry.clone();
      trash.push(material, geometry);
      const copy = new THREE.Mesh(geometry, material);
      if (wrap?.space === 'world') {
        // 집에 붙은 면: 모양을 제자리에 옮겨 놓고 집 전체 좌표로 무늬를 매겨, 벽 조각 사이에서 무늬가 이어지게 한다.
        geometry.applyMatrix4(mesh.matrixWorld);
        projectUv(geometry, unit, false);
      } else {
        mesh.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
        if (wrap) projectUv(geometry, copy.scale, wrap.grain);
      }
      if (material.transparent) copy.visibleToShadowRays = false; // 유리가 햇빛을 막지 않게
      scene.add(copy);
    });
  }

  // 하늘: 위는 파랗고 지평선 아래는 밝은 땅. 창으로 이 빛이 들어와 방 안에서 되비친다.
  const sky = new GradientEquirectTexture(256);
  sky.topColor.setRGB(0.52, 0.72, 1.0);
  sky.bottomColor.setRGB(0.62, 0.6, 0.56);
  sky.exponent = 1.2;
  sky.update();
  trash.push(sky);
  scene.environment = sky;
  scene.background = sky;
  scene.environmentIntensity = cfg.sky;
  scene.backgroundIntensity = cfg.sky;

  if (cfg.sun > 0) {
    const sun = new THREE.DirectionalLight(cfg.sunTint, cfg.sun);
    sun.position.copy(o.sun).multiplyScalar(30);
    scene.add(sun, sun.target);
  }
  if (cfg.lamp > 0) {
    // 천장 조명: 둥근 매입등. 아래를 비추고, 올려다보면 빛나는 원으로 보인다.
    // 등 하나의 밝기는 그 등이 맡는 바닥 넓이에 맞춰, 등이 많은 방이나 적은 방이나 바닥은 비슷하게 밝게 한다.
    const size = LAMP_GLOW_R * 2, area = Math.PI * LAMP_GLOW_R ** 2;
    for (const { at, share } of o.lamps) {
      const lamp = new THREE.RectAreaLight(cfg.lampTint, (cfg.lamp * share) / area, size, size);
      lamp.isCircular = true;
      lamp.visibleToCameraRays = true;
      lamp.position.copy(at);
      lamp.lookAt(at.x, 0, at.z);
      scene.add(lamp);
    }
  }
  scene.updateMatrixWorld(true);

  const camera = o.camera.clone();
  camera.updateMatrixWorld(true);

  const tracer = new WebGPUPathTracer(renderer);
  tracer.maxBounces = cfg.bounces;
  tracer.maxSamples = cfg.samples;
  tracer.renderScale = cfg.scale;
  tracer.frameBudget = cfg.budget;
  let denoiser: InstanceType<typeof OIDNDenoiser> | null = null;
  if (cfg.denoise) {
    denoiser = new OIDNDenoiser({ initUNetFromURL, auxWeightsUrl: WEIGHTS_URL });
    denoiser.addEventListener('error', (e) => console.warn('잡음 제거를 하지 못했습니다.', e.error));
    tracer.setDenoiser(denoiser);
  }
  const started = performance.now();
  let stopped = false;
  tracer.addEventListener('progress', (e) => {
    if (stopped) return;
    if (e.stage === 'rendering' && e.samples) {
      o.onProgress(`빛을 계산하는 중 ${Math.min(100, Math.round((e.samples.avg / cfg.samples) * 100))}%`, 'working');
    } else if (e.stage === 'denoising') {
      o.onProgress('잡음을 지우는 중', 'working');
    } else if (e.stage !== 'rendering') {
      o.onProgress('장면을 준비하는 중', 'working');
    }
  });
  tracer.addEventListener('complete', () => {
    if (!stopped) o.onProgress(`완성 (${((performance.now() - started) / 1000).toFixed(0)}초 걸림)`, 'done');
  });
  await tracer.setScene(scene, camera);
  if (!stopped) renderer.setAnimationLoop(() => tracer.renderSample());

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      renderer.setAnimationLoop(null);
      canvas.remove();
      // 그래픽 칩에서 읽어 오던 값(진행률)이 마저 돌아온 뒤에 치운다. 바로 치우면 읽기가 끊겼다는 오류가 난다.
      window.setTimeout(() => {
        tracer.dispose();
        denoiser?.dispose();
        for (const t of trash) t.dispose();
        renderer.dispose();
      }, 600);
    },
  };
}
