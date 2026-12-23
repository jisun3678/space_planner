import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Analysis, Resolved } from '../recognize/core.js';
import { buildCutout, buildModel, type Built } from '../furniture/build';
import type { Furniture } from '../furniture/types';
import type { Fixture } from '../fixtures/types';
import { angleToward, normalizeAngle, toPlan, type Eye, type Footprint, type Guide } from '../placement/geometry';
import type { Placement } from '../placement/types';
import type { Finish } from './floors';
import { hidesFloor, type Rect } from './cutaway';
import { createRichRender, skyTexture, sunDirection, type RichRender } from './rich';
import { startPhoto, type PhotoJob } from './photo';
import { baseboards, lampSpots } from './trim';

/** 방에 놓인 가구 한 점과 그 상태 */
export interface PlacedView {
  placement: Placement;
  furniture: Furniture;
  footprint: Footprint;
  state: 'ok' | 'warn' | 'collide';
}

interface Props {
  imageUrl: string;
  analysis: Analysis;
  resolved: Resolved;
  /** 이미지 1픽셀이 실제 몇 mm인지 */
  mmPerPx: number;
  /** angle·top은 밖에서 내려다보는 시점, walk는 방 안에 서서 보는 사람 시점 */
  view: 'angle' | 'top' | 'walk';
  /** 값이 바뀔 때마다 카메라를 view 위치로 되돌린다(같은 보기 버튼을 다시 눌렀을 때). */
  viewNonce: number;
  /** 사람 시점에서 서 있는 자리와 바라보는 방향 */
  eye: Eye | null;
  /** 눈높이(mm) */
  eyeHeight: number;
  /** 3D에 세울 붙박이(장애물로 켜 둔 것만) */
  fixtures: Fixture[];
  /** 사람 시점에서 방마다 깔 바닥(방 id별). 없는 방은 기본 마루. */
  finishes: Map<number, Finish>;
  placed: PlacedView[];
  selectedId: string | null;
  /** 고른 가구에서 주변까지의 거리 */
  guides: Guide[];
  /** 가구를 끌어서 옮기거나 돌릴 수 있는지 */
  editable: boolean;
  /** 밖에서 볼 때, 방 안을 가리는 카메라 쪽 벽을 낮출지 */
  cutaway: boolean;
  /** 실감 표현(실험): 구석 음영과 색감 보정, 사람 시점에서는 창으로 드는 햇빛과 창밖 하늘 */
  rich: boolean;
  /** 사진처럼 보기(실험): 켜면 사람 시점의 지금 장면을 빛 반사까지 계산해서 그 위에 그린다 */
  photo: boolean;
  /** 사진처럼 보기의 진행 상황 */
  onPhoto(text: string, state: 'working' | 'done' | 'error'): void;
  onSelect(id: string | null): void;
  /** 평면도 픽셀 좌표로 옮긴다 */
  onMove(id: string, x: number, y: number): void;
  /** 손잡이를 끌어 돌린 각도(도). 맞춤(5도 단위 등)은 받는 쪽에서 한다. */
  onTurn(id: string, angle: number): void;
  /** 사람 시점에서 끌어서 고개를 돌렸을 때(도) */
  onLook(yaw: number): void;
  /** 사람 시점에서 바닥을 눌러 그 자리로 갈 때(평면도 픽셀) */
  onStand(x: number, y: number): void;
  /** 사람 시점에서 키보드로 걸을 때: 지금 자리에서 옮길 거리(평면도 픽셀)와 돌 각도(도) */
  onWalk(dx: number, dy: number, dyaw: number): void;
  onKeyDown?(e: React.KeyboardEvent): void;
}

// 평면도에는 높이 정보가 없어서 기본값을 쓴다(미터).
const WALL_H = 2.4, HEAD_H = 2.1, SILL_H = 0.9, LEAF_T = 0.04;
// 마감 치수(미터): 걸레받이 높이·두께, 문틀 두께·벽에서 튀어나온 정도·문선 너비, 창틀 굵기·깊이, 매입등 반지름
const BASE_H = 0.07, BASE_T = 0.012, JAMB_T = 0.03, PROUD = 0.012, CASING_W = 0.05, SASH = 0.05, SASH_DEPTH = 0.12, LAMP_R = 0.1;
const BEAM = 6; // 창으로 드는 햇빛의 세기(실감 표현)
const STUB_H = 0.12; // 낮춘 벽의 높이. 벽 자리가 남아야 방 구획이 읽힌다.
const COLOUR = { ok: 0x2457d6, warn: 0xc77700, collide: 0xd83a34 } as const;
const ORBIT_FOV = 32, WALK_FOV = 65; // 사람 시점은 방 안에서 넓게 보이도록 화각을 넓힌다.
// 그림자를 만드는 빛의 방향(빛이 오는 쪽). 거의 위에서 살짝 기울여서, 그림자가 물건 발치에 짧게 떨어지게 한다.
const LAMP_DIR = new THREE.Vector3(0.16, 1, 0.12).normalize();
const SHADOW_DARK = 0.3; // 바닥 그림자의 짙기
const WALK_SPEED = 1.4, RUN_SPEED = 2.8, TURN_SPEED = 100; // 걷는 속도·Shift를 누른 속도(m/초), 도는 속도(도/초)
/** 걷는 데 쓰는 키. 글자는 자판 위치(code)로 읽어서 한글 입력 상태에서도 동작한다. */
const WALK_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const PLANK_TILE = 2.4; // 마루 무늬 한 장이 덮는 바닥(미터)
const TILE_TILE = 0.6; // 타일 무늬 한 장(타일 2x2장)이 덮는 바닥(미터). 타일 한 장은 300mm.
const HANDLE_OUT = 0.24; // 돌리는 손잡이가 가구의 앞 오른쪽 모서리에서 바깥으로 나온 거리(미터, 가로·깊이 방향 각각)

/** 손잡이의 자리(가구 기준 좌표, 평면도 픽셀). 거리선이 지나는 면 가운데를 피해 모서리 쪽에 둔다. */
const handleSpot = (f: Footprint, S: number) => ({ lx: f.hw + HANDLE_OUT / S, lz: f.hd + HANDLE_OUT / S });

interface Entry { key: string; root: THREE.Group; built: Built }

/** 함께 낮아지는 벽 한 조각(벽 하나, 또는 문·창 한 곳에 딸린 것들) */
interface Cut {
  rect: Rect;
  /** y0~y1은 원래 높이 범위. keep이면 낮춰도 밑동이 남고(벽·창턱), 아니면 사라진다(문 위 벽·유리·문짝). */
  parts: { mesh: THREE.Mesh; y0: number; y1: number; keep: boolean }[];
  low: boolean;
  /** 지금 높이: 1이면 다 선 것, 0이면 다 낮춘 것 */
  k: number;
}

interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  /** 집·가구·표시를 함께 원점 가운데로 옮기는 묶음 */
  content: THREE.Group;
  house: THREE.Group;
  furniture: THREE.Group;
  overlay: THREE.Group;
  entries: Map<string, Entry>;
  overlayTrash: { dispose(): void }[];
  labels: Map<string, THREE.CanvasTexture>;
  environment: THREE.Texture;
  wood: THREE.CanvasTexture;
  /** 마루 무늬의 평균 색(선형 RGB). 평면도에서 읽은 색에 맞춰 물들일 때 기준으로 쓴다. */
  woodMean: [number, number, number];
  tile: THREE.CanvasTexture;
  fill: THREE.AmbientLight;
  lamp: THREE.DirectionalLight;
  /** 위아래에서 고르게 드는 빛 */
  hemi: THREE.HemisphereLight;
  /** 벽을 뚫고 고르게 비추는 빛(면마다 밝기가 달라 보이게 하는 용도) */
  sun: THREE.DirectionalLight;
  /** 실감 표현: 창으로 드는 햇빛, 창밖 하늘, 평소 배경색, 후처리를 거쳐 그리는 길, 바닥 그림자 받이 */
  beam: THREE.DirectionalLight;
  sky: THREE.Texture;
  plainSky: THREE.Color;
  rich: RichRender;
  shade: THREE.Mesh | null;
  handle: THREE.Mesh | null;
  radius: number;
  /** 시점에 따라 바꿔 보여 주는 것: 평면도 그림 바닥(밖에서 볼 때) / 마루 바닥과 천장(사람 시점) */
  planFloor: THREE.Object3D | null;
  walkFloor: THREE.Object3D | null;
  ceiling: THREE.Object3D | null;
  /** 마감(걸레받이·문틀·창틀·천장 매입등). 사람 시점에서만 보인다. */
  trim: THREE.Object3D | null;
  /** 천장 매입등의 자리(장면 좌표)와 등 하나가 맡는 바닥 넓이(㎡) */
  lamps: { at: THREE.Vector3; share: number }[];
  /** 카메라 쪽 벽 낮추기: 벽 조각들, 방 바닥(평면도 픽셀), 마지막으로 판정한 카메라 자리, 다음 판정에서 바로 맞출지 */
  cuts: Cut[];
  floorRects: Rect[];
  cutKey: string;
  cutSnap: boolean;
  /** 사람 시점의 카메라 자리(목표 자리로 부드럽게 따라간다)와 고개 높낮이(라디안) */
  walk: { pos: THREE.Vector3; pitch: number; snap: boolean };
}

/** 마루 무늬. 가로로 긴 널을 줄마다 어긋나게 깔고, 가장자리에서 이어지게 그린다. */
function woodTexture(): THREE.CanvasTexture {
  const size = 1024, rows = 16, rowH = size / rows; // 한 줄 150mm
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  let seed = 11;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  /** 가로로 넘치는 부분은 왼쪽에서 다시 그려서 무늬가 끊기지 않게 한다. */
  const span = (x: number, y: number, w: number, h: number) => { ctx.fillRect(x, y, w, h); ctx.fillRect(x - size, y, w, h); };
  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    let x = rnd() * size;
    const cuts = [0.3 + rnd() * 0.1, 0.3 + rnd() * 0.1];
    for (const len of [cuts[0], cuts[1], 1 - cuts[0] - cuts[1]].map((v) => v * size)) {
      ctx.fillStyle = `hsl(${32 + rnd() * 4} ${26 + rnd() * 8}% ${71 + rnd() * 6}%)`;
      span(x, y, len, rowH);
      ctx.fillStyle = 'rgba(96, 66, 36, 0.05)';
      for (let i = 0; i < 7; i++) span(x + rnd() * len * 0.3, y + rnd() * rowH, len * (0.4 + rnd() * 0.3), 1 + rnd() * 1.5); // 나뭇결
      ctx.fillStyle = 'rgba(70, 48, 26, 0.22)';
      span(x, y, 1.5, rowH); // 널 끝의 이음매
      x = (x + len) % size;
    }
    ctx.fillStyle = 'rgba(70, 48, 26, 0.2)';
    ctx.fillRect(0, y, size, 1.5); // 줄 사이 이음매
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/** 타일 무늬. 거의 흰 타일 2x2장과 줄눈. 색은 재질 쪽에서 평면도 색으로 물들인다. */
function tileTexture(): THREE.CanvasTexture {
  const size = 512, half = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  [248, 243, 245, 250].forEach((tone, i) => {
    ctx.fillStyle = `rgb(${tone}, ${tone}, ${tone})`;
    ctx.fillRect((i % 2) * half, (i >> 1) * half, half, half);
  });
  ctx.fillStyle = 'rgb(206, 206, 204)'; // 줄눈
  for (const at of [0, half]) { ctx.fillRect(at - 2, 0, 4, size); ctx.fillRect(0, at - 2, size, 4); }
  ctx.fillRect(size - 2, 0, 2, size); ctx.fillRect(0, size - 2, size, 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/** 무늬의 평균 색(선형 RGB) */
function meanColour(texture: THREE.CanvasTexture): [number, number, number] {
  const canvas = texture.image as HTMLCanvasElement;
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  const c = new THREE.Color(), sum = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < data.length; i += 4 * 37) {
    c.setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, THREE.SRGBColorSpace);
    sum[0] += c.r; sum[1] += c.g; sum[2] += c.b; count++;
  }
  return [sum[0] / count, sum[1] / count, sum[2] / count];
}

/** 시점에 맞는 바닥과 천장을 보여 준다. */
function showFor(stage: Stage, walk: boolean) {
  if (stage.planFloor) stage.planFloor.visible = !walk;
  if (stage.walkFloor) stage.walkFloor.visible = walk;
  if (stage.ceiling) stage.ceiling.visible = walk;
  if (stage.trim) stage.trim.visible = walk;
}

/**
 * 실감 표현을 켜고 끈다. 방 안(사람 시점)에서는 천장과 벽이 햇빛을 막고 창으로만 빛이 들게 하고,
 * 위에서 비추던 그림자 빛은 천장에 막히므로 끈다(가구 발치의 어둠은 구석 음영이 맡는다).
 */
function applyLook(stage: Stage, rich: boolean, walking: boolean) {
  const indoors = rich && walking;
  stage.renderer.toneMapping = rich ? THREE.NeutralToneMapping : THREE.NoToneMapping;
  stage.scene.background = indoors ? stage.sky : stage.plainSky;
  stage.beam.intensity = indoors ? BEAM : 0;
  stage.beam.castShadow = indoors;
  stage.lamp.castShadow = !indoors;
  // 방 안에서는 바닥에서 되비친 빛처럼 아래쪽 빛을 따뜻하고 밝게 해서 벽이 푸르스름한 회색으로 가라앉지 않게 하고,
  // 고르게 비추는 빛은 줄여서 햇빛이 든 자리가 도드라지게 한다.
  stage.hemi.intensity = indoors ? 1.8 : 2.0;
  stage.hemi.groundColor.set(indoors ? 0xf1ebe2 : 0xcfd4dc);
  stage.sun.intensity = indoors ? 0.35 : 1.1;
  stage.fill.intensity = walking ? (rich ? 0.45 : 0.6) : 0;
  if (stage.ceiling) stage.ceiling.castShadow = indoors;
  if (stage.shade) stage.shade.visible = !indoors;
  stage.walkFloor?.traverse((o) => { o.receiveShadow = indoors; });
}

function applyCut(cut: Cut) {
  const limit = STUB_H + (WALL_H - STUB_H) * cut.k;
  for (const p of cut.parts) {
    const h = Math.min(p.y1, limit) - p.y0;
    const show = h > 0.01 && (p.keep || cut.k > 0.05);
    p.mesh.visible = show;
    if (show) { p.mesh.scale.y = h / (p.y1 - p.y0); p.mesh.position.y = p.y0 + h / 2; }
  }
}

/**
 * 방 안을 가리는 벽을 낮추고, 가리지 않게 된 벽은 다시 세운다. 높이는 부드럽게 바꾼다.
 * on이 false면(사람 시점이거나 기능을 껐을 때) 모든 벽을 세운다. S는 평면도 1픽셀의 길이(미터).
 */
function updateCuts(stage: Stage, dt: number, on: boolean, S: number) {
  const { camera, content } = stage;
  const p = camera.position;
  const key = on ? `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)},${S}` : 'off';
  if (key !== stage.cutKey) {
    stage.cutKey = key;
    const cam = { x: (p.x - content.position.x) / S, y: (p.z - content.position.z) / S, height: p.y };
    for (const cut of stage.cuts) cut.low = on && hidesFloor(cut.rect, stage.floorRects, cam, S, WALL_H);
  }
  // 집을 새로 지었거나 사람 시점으로 들어갈 때는 벽이 움직이는 모습을 보이지 않고 바로 맞춘다.
  const ease = stage.cutSnap || !on ? 1 : 1 - Math.exp(-dt * 10);
  stage.cutSnap = false;
  for (const cut of stage.cuts) {
    const goal = cut.low ? 0 : 1;
    if (cut.k === goal) continue;
    cut.k += (goal - cut.k) * ease;
    if (Math.abs(goal - cut.k) < 0.01) cut.k = goal;
    applyCut(cut);
  }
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

/** 거리 숫자를 적은 작은 팻말 */
function labelTexture(stage: Stage, text: string): THREE.CanvasTexture {
  const hit = stage.labels.get(text);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(255,255,255,0.94)';
  ctx.beginPath();
  ctx.roundRect(4, 14, 248, 68, 16);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#2457d6';
  ctx.stroke();
  ctx.fillStyle = '#18202c';
  ctx.font = '600 40px -apple-system, "Apple SD Gothic Neo", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 50);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  if (stage.labels.size > 300) { for (const t of stage.labels.values()) t.dispose(); stage.labels.clear(); }
  stage.labels.set(text, texture);
  return texture;
}

/** 인식 결과를 3D로 세우고, 그 안에 가구를 놓는다. 가구는 끌어서 옮기고 손잡이로 돌린다. */
export function Scene3D(props: Props) {
  const { imageUrl, analysis, resolved, mmPerPx, view, viewNonce, fixtures, finishes, placed, selectedId, guides, editable, rich, photo, onKeyDown } = props;
  const walking = view === 'walk' && props.eye !== null;
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const fittedFor = useRef('');
  // 마우스 처리기는 한 번만 달고, 그때그때의 값은 여기서 읽는다.
  const live = useRef(props);
  useEffect(() => { live.current = props; });

  // 렌더러·카메라·마우스 처리는 한 번만 만든다.
  useEffect(() => {
    const host = hostRef.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    const scene = new THREE.Scene();
    const plainSky = new THREE.Color(0xe9edf3);
    scene.background = plainSky;
    const hemi = new THREE.HemisphereLight(0xffffff, 0xcfd4dc, 2.0);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 1.1);
    sun.position.set(6, 12, 4);
    scene.add(sun);
    // 방 안에서 볼 때는 벽이 어둡게 가라앉지 않도록 고른 빛을 더한다(밖에서 볼 때는 끈다).
    const fill = new THREE.AmbientLight(0xffffff, 0);
    scene.add(fill);
    // 그림자 전용 빛. 밝기는 거의 보태지 않고 그림자만 만든다(범위는 집 크기에 맞춰 집을 지을 때 정한다).
    const lamp = new THREE.DirectionalLight(0xffffff, 0.25);
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(4096, 4096);
    lamp.shadow.radius = 4;
    lamp.shadow.bias = -0.0003;
    lamp.shadow.normalBias = 0.015;
    scene.add(lamp);
    // 실감 표현에서 창으로 드는 햇빛. 평소에는 꺼 둔다(방향과 범위는 집을 지을 때 정한다).
    const beam = new THREE.DirectionalLight(0xffedd2, 0);
    beam.shadow.mapSize.set(4096, 4096);
    beam.shadow.radius = 3;
    beam.shadow.bias = -0.0004;
    beam.shadow.normalBias = 0.02;
    scene.add(beam);
    const sky = skyTexture();
    // 가구의 금속·유광 면이 검게 죽지 않도록 주변 반사광을 준비한다. 장면 전체에 깔면 벽까지 하얗게 뜨므로 가구 재질에만 입힌다.
    const pmrem = new THREE.PMREMGenerator(renderer);
    const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const wood = woodTexture();
    wood.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const tile = tileTexture();
    tile.anisotropy = wood.anisotropy;

    const camera = new THREE.PerspectiveCamera(ORBIT_FOV, 1, 0.1, 500);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.enableDamping = true;
    const content = new THREE.Group();
    const house = new THREE.Group(), furniture = new THREE.Group(), overlay = new THREE.Group();
    content.add(house, furniture, overlay);
    scene.add(content);
    const stage: Stage = {
      renderer, scene, camera, controls, content, house, furniture, overlay,
      entries: new Map(), overlayTrash: [], labels: new Map(), environment, wood, woodMean: meanColour(wood), tile, fill, lamp, handle: null, radius: 1,
      hemi, sun, beam, sky, plainSky, rich: createRichRender(renderer, scene, camera, [overlay]), shade: null,
      planFloor: null, walkFloor: null, ceiling: null, trim: null, lamps: [],
      cuts: [], floorRects: [], cutKey: '', cutSnap: true,
      walk: { pos: new THREE.Vector3(), pitch: 0, snap: true },
    };
    stageRef.current = stage;
    fittedFor.current = ''; // 카메라를 새로 만들었으니 시점도 다시 맞춰야 한다.
    const canvas = renderer.domElement;
    host.appendChild(canvas);

    const resize = () => {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      stage.rich.setSize(w, h, renderer.getPixelRatio());
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();
    // ── 키보드로 걷기(사람 시점) ──
    const keys = new Set<string>();
    let fast = false;
    const onKey = (e: KeyboardEvent) => {
      fast = e.shiftKey;
      if (e.type === 'keyup') { keys.delete(e.code); return; }
      const now = live.current;
      if (now.view !== 'walk' || !now.eye || e.metaKey || e.ctrlKey || e.altKey || !WALK_KEYS.has(e.code)) return;
      if (e.code.startsWith('Arrow') && now.selectedId) return; // 가구를 골랐을 때 화살표는 그 가구를 옮긴다.
      keys.add(e.code);
      e.preventDefault();
    };
    const onBlur = () => keys.clear();
    host.addEventListener('keydown', onKey);
    host.addEventListener('keyup', onKey);
    host.addEventListener('blur', onBlur);

    const clock = new THREE.Clock();
    const goal = new THREE.Vector3();
    renderer.setAnimationLoop(() => {
      const dt = Math.min(clock.getDelta(), 0.1);
      const { view: mode, eye, eyeHeight, mmPerPx: scale, cutaway, rich, photo: frozen } = live.current;

      const inside = mode === 'walk' && eye !== null;
      if (inside && keys.size > 0) {
        // 누르고 있는 키만큼 걷거나 돈다. 벽·가구에 막히는지는 받는 쪽에서 가린다.
        const held = (...codes: string[]) => (codes.some((k) => keys.has(k)) ? 1 : 0);
        const ahead = held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown');
        const side = held('KeyD') - held('KeyA');
        const turn = held('KeyE', 'ArrowRight') - held('KeyQ', 'ArrowLeft');
        if (ahead || side || turn) {
          const yaw = THREE.MathUtils.degToRad(eye.yaw), fx = -Math.sin(yaw), fy = Math.cos(yaw);
          const step = ((fast ? RUN_SPEED : WALK_SPEED) * dt * 1000) / scale / (Math.hypot(ahead, side) || 1);
          live.current.onWalk((ahead * fx - side * fy) * step, (ahead * fy + side * fx) * step, turn * TURN_SPEED * dt);
        }
      }
      // 사진처럼 보기가 그리는 동안에는 여기서 쉬어서 그래픽 칩을 양보한다(걷기 키는 위에서 받아, 움직이면 사진이 닫힌다).
      if (frozen) return;
      if (inside) {
        // 서 있는 자리로 부드럽게 걸어가고, 바라보는 방향으로 고개를 돌린다.
        const S = scale / 1000, walk = stage.walk;
        goal.set(content.position.x + eye.x * S, eyeHeight / 1000, content.position.z + eye.y * S);
        if (walk.snap) { walk.pos.copy(goal); walk.snap = false; } else walk.pos.lerp(goal, 1 - Math.exp(-dt * 9));
        const yaw = THREE.MathUtils.degToRad(eye.yaw), level = Math.cos(walk.pitch);
        camera.position.copy(walk.pos);
        camera.lookAt(walk.pos.x - Math.sin(yaw) * level, walk.pos.y + Math.sin(walk.pitch), walk.pos.z + Math.cos(yaw) * level);
      } else {
        controls.update();
      }
      updateCuts(stage, dt, cutaway && !inside, scale / 1000);
      // 누끼 사진은 옆에서 찍은 그림이라, 위에서 내려다볼 때는 숨기고 바닥 자리만 남긴다.
      const flat = !inside && controls.getPolarAngle() < 0.45;
      for (const entry of stage.entries.values()) if (entry.built.sprite) entry.built.sprite.visible = !flat;
      if (rich) stage.rich.render(); else renderer.render(scene, camera);
    });

    // ── 가구 끌기 ──
    const raycaster = new THREE.Raycaster();
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const aim = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    };
    /** 마우스가 가리키는 바닥 위치(평면도 픽셀) */
    const floorPoint = (): { x: number; y: number } | null => {
      const hit = raycaster.ray.intersectPlane(floor, new THREE.Vector3());
      if (!hit) return null;
      const S = live.current.mmPerPx / 1000;
      return { x: (hit.x - content.position.x) / S, y: (hit.z - content.position.z) / S };
    };
    type Drag =
      | { kind: 'move'; id: string; dx: number; dy: number }
      | { kind: 'turn'; id: string }
      | { kind: 'look'; x: number; y: number; yaw: number; pitch: number; walk: boolean };
    let drag: Drag | null = null;

    /** 화면에 실제로 보이는 면이나 누끼 사진인지. 모서리 선은 판정 범위가 넓어서 가구 밖을 눌러도 잡히므로 뺀다. */
    const solid = (h: THREE.Intersection) => {
      const o = h.object as THREE.Mesh & THREE.Sprite;
      if (!o.isMesh && !o.isSprite) return false;
      for (let n: THREE.Object3D | null = o; n; n = n.parent) if (!n.visible) return false;
      return true;
    };

    const onDown = (e: PointerEvent) => {
      const now = live.current;
      const walk = now.view === 'walk' && now.eye !== null;
      if (e.button !== 0 || (!now.editable && !walk)) return;
      host.focus({ preventScroll: true });
      aim(e);
      drag = null;
      if (now.editable) {
        // 사람 시점에서는 벽 뒤에 있는 가구가 벽을 뚫고 잡히지 않게 한다.
        const cover = walk ? raycaster.intersectObject(stage.house, true).find((h) => solid(h) && !h.object.userData.floor)?.distance ?? Infinity : Infinity;
        const selected = now.selectedId;
        const grip = selected && stage.handle ? raycaster.intersectObject(stage.handle)[0] : undefined;
        if (selected && grip && grip.distance < cover) {
          drag = { kind: 'turn', id: selected };
        } else {
          const hit = raycaster.intersectObjects([...stage.entries.values()].map((en) => en.root), true).find(solid);
          let node: THREE.Object3D | null = hit && hit.distance < cover ? hit.object : null;
          while (node && !node.userData.placementId) node = node.parent;
          const id = node?.userData.placementId as string | undefined;
          const p = id ? now.placed.find((v) => v.placement.id === id)?.placement : undefined;
          const at = floorPoint();
          if (id && p && at) {
            now.onSelect(id);
            drag = { kind: 'move', id, dx: p.x - at.x, dy: p.y - at.y };
          }
        }
      }
      if (!drag) {
        drag = { kind: 'look', x: e.clientX, y: e.clientY, yaw: now.eye?.yaw ?? 0, pitch: stage.walk.pitch, walk };
        if (!walk) return; // 밖에서 볼 때 빈 곳을 끌면 시점 돌리기에 맡긴다.
      }
      controls.enabled = false;
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      if (drag.kind === 'look') {
        if (!drag.walk) return;
        // 끄는 만큼 장면이 손을 따라온다(오른쪽으로 끌면 고개는 왼쪽으로).
        const perPx = THREE.MathUtils.degToRad(camera.fov) / Math.max(canvas.clientHeight, 1);
        stage.walk.pitch = THREE.MathUtils.clamp(drag.pitch + (e.clientY - drag.y) * perPx, -1.2, 1.2);
        live.current.onLook(normalizeAngle(drag.yaw - THREE.MathUtils.radToDeg((e.clientX - drag.x) * perPx)));
        return;
      }
      aim(e);
      const at = floorPoint();
      if (!at) return;
      if (drag.kind === 'move') { live.current.onMove(drag.id, at.x + drag.dx, at.y + drag.dy); return; }
      const id = drag.id;
      const f = live.current.placed.find((v) => v.placement.id === id)?.footprint;
      if (!f) return;
      // 손잡이는 앞 정면이 아니라 모서리 쪽에 있으므로, 그만큼의 각도를 빼야 잡은 순간 가구가 튀지 않는다.
      const spot = handleSpot(f, live.current.mmPerPx / 1000);
      const offset = (Math.atan2(-spot.lx, spot.lz) * 180) / Math.PI;
      live.current.onTurn(id, angleToward(f.cx, f.cy, at.x, at.y) - offset);
    };
    const onUp = (e: PointerEvent) => {
      if (!drag) return;
      const now = live.current;
      const still = drag.kind === 'look' && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4;
      if (drag.kind !== 'look' || drag.walk) {
        controls.enabled = now.view !== 'walk';
        if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
        canvas.style.cursor = '';
      }
      if (drag.kind === 'look' && still) {
        // 끌지 않고 누르기만 했을 때: 사람 시점에서 바닥이면 그 자리로 가고, 그 밖에는 선택을 푼다.
        let stood = false;
        if (drag.walk && e.type === 'pointerup') {
          aim(e);
          const hit = raycaster.intersectObjects([stage.house, stage.furniture], true).find(solid);
          if (hit?.object.userData.floor) {
            const S = now.mmPerPx / 1000;
            now.onStand((hit.point.x - content.position.x) / S, (hit.point.z - content.position.z) / S);
            stood = true;
          }
        }
        if (!stood) now.onSelect(null);
      }
      drag = null;
    };
    // 시점 조작보다 먼저 받아야 가구를 잡았을 때 시점이 같이 돌지 않는다.
    canvas.addEventListener('pointerdown', onDown, { capture: true });
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    return () => {
      observer.disconnect();
      renderer.setAnimationLoop(null);
      host.removeEventListener('keydown', onKey);
      host.removeEventListener('keyup', onKey);
      host.removeEventListener('blur', onBlur);
      canvas.removeEventListener('pointerdown', onDown, { capture: true });
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      for (const entry of stage.entries.values()) entry.built.dispose();
      for (const t of stage.overlayTrash) t.dispose();
      for (const t of stage.labels.values()) t.dispose();
      environment.dispose();
      stage.rich.dispose();
      sky.dispose();
      wood.dispose();
      tile.dispose();
      controls.dispose();
      renderer.dispose();
      canvas.remove();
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
    wallMat.userData.surface = 'wall'; // 사진처럼 보기에서 벽지 결을 입힐 면
    wallMat.shadowSide = THREE.DoubleSide; // 벽 조각이 맞닿은 모서리 틈으로 햇빛이 새지 않게 앞뒤 면 모두 그림자를 드리운다.
    const glassMat = material(new THREE.MeshLambertMaterial({ color: 0x9cc7e6, transparent: true, opacity: 0.38 }));
    const frameMat = material(new THREE.MeshLambertMaterial({ color: 0x4a5261 }));
    const leafMat = material(new THREE.MeshLambertMaterial({ color: 0xc9c2b6 }));
    const fixtureMat = material(new THREE.MeshLambertMaterial({ color: 0xdcd8cf }));

    /** shade: 'cast'는 그림자를 드리우고 받는 것, 'receive'는 받기만, 'none'은 그림자와 무관(유리 등) */
    const box = (x: number, y: number, w: number, h: number, y0: number, y1: number, mat: THREE.Material, shade: 'cast' | 'receive' | 'none' = 'cast') => {
      const geo = new THREE.BoxGeometry(w * S, y1 - y0, h * S);
      disposables.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = shade === 'cast';
      mesh.receiveShadow = shade !== 'none';
      mesh.position.set((x + w / 2) * S, (y0 + y1) / 2, (y + h / 2) * S);
      house.add(mesh);
      return { mesh, y0, y1 };
    };

    // 바닥: 방(과 문턱)마다 평면도 이미지를 잘라 붙인다.
    const texture = new THREE.TextureLoader().load(imageUrl);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = stage.renderer.capabilities.getMaxAnisotropy();
    disposables.push(texture);
    /** 수평면 여러 장을 한 덩어리로 모은다. */
    const sheet = () => ({ pos: [] as number[], uv: [] as number[], idx: [] as number[] });
    type Sheet = ReturnType<typeof sheet>;
    /** 평면도의 한 구역을 수평면으로 깐다. top은 바닥에서의 높이(미터). tile이 0이면 평면도 그림을 그대로, 아니면 그 길이(미터)마다 되풀이되는 무늬를 실제 크기로 입힌다. */
    const lay = (to: Sheet, r: { x: number; y: number; w: number; h: number }, top: number, tile: number) => {
      const n = to.pos.length / 3;
      const x0 = r.x, x1 = r.x + r.w, y0 = r.y, y1 = r.y + r.h;
      to.pos.push(x0 * S, top, y0 * S, x1 * S, top, y0 * S, x1 * S, top, y1 * S, x0 * S, top, y1 * S);
      if (!tile) {
        to.uv.push(
          x0 / analysis.width, 1 - y0 / analysis.height, x1 / analysis.width, 1 - y0 / analysis.height,
          x1 / analysis.width, 1 - y1 / analysis.height, x0 / analysis.width, 1 - y1 / analysis.height,
        );
      } else {
        const k = S / tile;
        to.uv.push(x0 * k, y0 * k, x1 * k, y0 * k, x1 * k, y1 * k, x0 * k, y1 * k);
      }
      to.idx.push(n, n + 2, n + 1, n, n + 3, n + 2);
    };
    const spread = (from: Sheet, mat: THREE.Material, parent: THREE.Object3D = house) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(from.pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(from.uv, 2));
      geo.setIndex(from.idx);
      geo.computeVertexNormals();
      disposables.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      parent.add(mesh);
      return mesh;
    };
    // 밖에서 볼 때는 평면도 그림을, 사람 시점에서는 방마다 평면도에서 읽은 마감(마루·타일)을 그 색으로 깐다.
    const planSheet = sheet(), topSheet = sheet(), shadeSheet = sheet();
    const lots = new Map<string, { sheet: Sheet; finish: Finish | null }>();
    const ground = (r: { x: number; y: number; w: number; h: number }, finish: Finish | null) => {
      const key = finish ? `${finish.kind}|${finish.colour.join(',')}` : 'default';
      let lot = lots.get(key);
      if (!lot) { lot = { sheet: sheet(), finish }; lots.set(key, lot); }
      lay(planSheet, r, 0, 0);
      lay(lot.sheet, r, 0, finish?.kind === 'tile' ? TILE_TILE : PLANK_TILE);
      lay(shadeSheet, r, 0.002, 0);
    };
    for (const room of resolved.rooms) for (const r of room.rects) ground(r, finishes.get(room.id) ?? null);
    for (const o of resolved.openings) {
      if (o.type === 'window' && o.exterior) continue;
      // 문턱은 맞닿은 방 가운데 넓은 쪽의 바닥을 이어서 깐다.
      const near = resolved.rooms
        .filter((room) => room.rects.some((r) => r.x <= o.x + o.w + 3 && r.x + r.w >= o.x - 3 && r.y <= o.y + o.h + 3 && r.y + r.h >= o.y - 3))
        .sort((p, q) => q.area - p.area)[0];
      ground(o, near ? finishes.get(near.id) ?? null : null);
    }
    // 붙박이: 종류별 높이의 상자로 세우고, 윗면에는 평면도 그림을 그대로 올려 싱크대·욕조 모양이 보이게 한다.
    for (const f of fixtures) {
      const top = Math.min(WALL_H, Math.max(0.03, f.heightMm / 1000));
      box(f.x, f.y, f.w, f.h, 0, top, fixtureMat);
      lay(topSheet, f, top + 0.003, 0);
      lay(shadeSheet, f, top + 0.005, 0);
    }
    const planMat = material(new THREE.MeshBasicMaterial({ map: texture }));
    stage.planFloor = spread(planSheet, planMat);
    stage.planFloor.userData.floor = true; // 눌러서 그 자리로 갈 수 있는 면
    const walkFloor = new THREE.Group();
    const tint = new THREE.Color();
    for (const { sheet: lot, finish } of lots.values()) {
      const mat = material(new THREE.MeshLambertMaterial({ map: finish?.kind === 'tile' ? stage.tile : stage.wood }));
      if (finish) {
        tint.setRGB(finish.colour[0] / 255, finish.colour[1] / 255, finish.colour[2] / 255, THREE.SRGBColorSpace);
        // 타일 무늬는 거의 흰색이라 그대로 물들이고, 마루 무늬는 제 색이 있으므로 평균 색이 평면도 색이 되도록 맞춘다.
        if (finish.kind === 'wood') {
          const fit = (want: number, have: number) => THREE.MathUtils.clamp(want / have, 0.2, 1.5);
          tint.setRGB(fit(tint.r, stage.woodMean[0]), fit(tint.g, stage.woodMean[1]), fit(tint.b, stage.woodMean[2]), THREE.LinearSRGBColorSpace);
        }
        mat.color.copy(tint);
      }
      spread(lot, mat, walkFloor).userData.floor = true;
    }
    house.add(walkFloor);
    stage.walkFloor = walkFloor;
    spread(topSheet, planMat);
    // 그림자는 바닥(과 붙박이 윗면) 바로 위에 깐 투명한 면이 받는다. 평면도 그림 바닥이든 마루든 같은 짙기로 드리운다.
    const shade = spread(shadeSheet, material(new THREE.ShadowMaterial({ opacity: SHADOW_DARK })));
    shade.receiveShadow = true;
    shade.raycast = () => {}; // 누르는 것은 그 아래 바닥이 받는다.
    stage.shade = shade;

    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    // 벽과 문·창은 조각마다 따로 낮출 수 있게 묶어 둔다.
    const cuts: Cut[] = [];
    for (const w of analysis.walls) {
      cuts.push({ rect: w, parts: [{ ...box(w.x, w.y, w.w, w.h, 0, WALL_H, wallMat), keep: true }], low: false, k: 1 });
      x0 = Math.min(x0, w.x); y0 = Math.min(y0, w.y);
      x1 = Math.max(x1, w.x + w.w); y1 = Math.max(y1, w.y + w.h);
    }

    for (const o of resolved.openings) {
      const parts: Cut['parts'] = [];
      const part = (made: { mesh: THREE.Mesh; y0: number; y1: number }, keep = false) => { parts.push({ ...made, keep }); };
      part(box(o.x, o.y, o.w, o.h, HEAD_H, WALL_H, wallMat)); // 문·창 위의 벽
      const len = o.dir === 'h' ? o.w : o.h;
      if (o.type === 'window') {
        // 바깥과 닿는 창은 창턱을 두고, 방과 방(발코니) 사이의 창은 바닥까지 내려오는 미서기문으로 본다.
        const sill = o.exterior ? SILL_H : 0;
        if (sill) part(box(o.x, o.y, o.w, o.h, 0, sill, wallMat), true);
        if (o.dir === 'h') {
          part(box(o.x, o.y + o.h / 2 - leafPx / 2, o.w, leafPx, sill, HEAD_H, glassMat, 'none'));
          part(box(o.x + o.w / 2 - leafPx, o.y + o.h / 2 - leafPx, leafPx * 2, leafPx * 2, sill, HEAD_H, frameMat, 'none'));
        } else {
          part(box(o.x + o.w / 2 - leafPx / 2, o.y, leafPx, o.h, sill, HEAD_H, glassMat, 'none'));
          part(box(o.x + o.w / 2 - leafPx, o.y + o.h / 2 - leafPx, leafPx * 2, leafPx * 2, sill, HEAD_H, frameMat, 'none'));
        }
      } else if (o.type === 'door' && o.exterior) {
        // 현관문은 닫아 둔다. 열어 두면 집 안에서 복도 대신 바깥 하늘이 보인다.
        const thick = o.dir === 'h' ? o.h : o.w, mid = thick / 2 - leafPx / 2;
        // 손잡이는 경첩 반대쪽 끝에서 7cm 안쪽, 높이 1m에 양면으로 달아 둔다.
        const grip = 0.12 / S, out = 0.05 / S, at = o.hingeEnd === 1 ? 0.07 / S : len - 0.07 / S - grip;
        if (o.dir === 'h') {
          part(box(o.x, o.y + mid, o.w, leafPx, 0, HEAD_H, leafMat));
          part(box(o.x + at, o.y + mid - out, grip, leafPx + out * 2, 0.99, 1.015, frameMat));
        } else {
          part(box(o.x + mid, o.y, leafPx, o.h, 0, HEAD_H, leafMat));
          part(box(o.x + mid - out, o.y + at, leafPx + out * 2, grip, 0.99, 1.015, frameMat));
        }
      } else if (o.hingeEnd !== undefined && o.swingSide !== undefined) {
        // 열리는 방향을 읽어낸 문만 문짝을 세운다(도면대로 90도 열린 상태).
        if (o.dir === 'h') {
          const hx = o.hingeEnd ? o.x + o.w - leafPx : o.x;
          part(box(hx, o.swingSide > 0 ? o.y + o.h : o.y - len, leafPx, len, 0, HEAD_H, leafMat));
        } else {
          const hy = o.hingeEnd ? o.y + o.h - leafPx : o.y;
          part(box(o.swingSide > 0 ? o.x + o.w : o.x - len, hy, len, leafPx, 0, HEAD_H, leafMat));
        }
      }
      cuts.push({ rect: o, parts, low: false, k: 1 });
    }
    stage.cuts = cuts;
    stage.floorRects = resolved.rooms.flatMap((room) => room.rects);
    stage.cutKey = ''; // 다음 화면에서 다시 판정하고,
    stage.cutSnap = true; // 새로 지은 벽은 움직임 없이 바로 그 높이로 둔다.

    // 집(과 그 안의 가구)을 원점 가운데로 옮긴다.
    if (x1 < x0) { x0 = 0; y0 = 0; x1 = analysis.width; y1 = analysis.height; }
    stage.content.position.set((-(x0 + x1) / 2) * S, 0, (-(y0 + y1) / 2) * S);
    stage.radius = 0.5 * Math.hypot((x1 - x0) * S, WALL_H, (y1 - y0) * S);

    // 그림자 빛이 집 전체를 덮도록 범위를 맞춘다.
    const reach = stage.radius + 0.5, lamp = stage.lamp;
    lamp.position.copy(LAMP_DIR).multiplyScalar(reach * 2);
    Object.assign(lamp.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: reach * 4 });
    lamp.shadow.camera.updateProjectionMatrix();
    // 창으로 드는 햇빛은 바깥 창이 많이 난 쪽에서 비스듬히 든다.
    const from = sunDirection(resolved.openings, stage.floorRects), beam = stage.beam;
    beam.position.set(from.x, from.up, from.y).multiplyScalar(reach * 2);
    Object.assign(beam.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: reach * 4 });
    beam.shadow.camera.updateProjectionMatrix();

    // 천장: 아래를 향한 면 한 장. 사람 시점에서만 보인다.
    const ceilingGeo = new THREE.PlaneGeometry((x1 - x0) * S, (y1 - y0) * S);
    disposables.push(ceilingGeo);
    const ceiling = new THREE.Mesh(ceilingGeo, material(new THREE.MeshBasicMaterial({ color: 0xf7f6f2 })));
    ceiling.material.userData.surface = 'ceiling';
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(((x0 + x1) / 2) * S, WALL_H, ((y0 + y1) / 2) * S);
    house.add(ceiling);
    stage.ceiling = ceiling;

    // 마감: 사람 시점에서 방이 빈 상자처럼 보이지 않게 걸레받이·문틀·창틀·천장 매입등을 단다.
    const trim = new THREE.Group();
    const trimMat = material(new THREE.MeshLambertMaterial({ color: 0xfbfaf7 }));
    trimMat.userData.surface = 'trim';
    const fit = (made: { mesh: THREE.Mesh }) => { trim.add(made.mesh); };
    const gaps = resolved.openings.map((o) => ({ x: o.x, y: o.y, w: o.w, h: o.h, walkable: !(o.type === 'window' && o.exterior) }));
    for (const b of baseboards(resolved.rooms, gaps, BASE_T / S)) fit(box(b.x, b.y, b.w, b.h, 0, BASE_H, trimMat, 'receive'));
    const jamb = JAMB_T / S, proud = PROUD / S, casing = CASING_W / S, sash = SASH / S;
    for (const o of resolved.openings) {
      // 벽을 따라가는 쪽(along)과 벽 두께 쪽(thick)으로 놓는다. 가로 벽이면 along이 x.
      const place = (a0: number, aLen: number, t0: number, tLen: number, y0: number, y1: number) => fit(o.dir === 'h'
        ? box(o.x + a0, o.y + t0, aLen, tLen, y0, y1, trimMat, 'receive')
        : box(o.x + t0, o.y + a0, tLen, aLen, y0, y1, trimMat, 'receive'));
      const len = o.dir === 'h' ? o.w : o.h, thick = o.dir === 'h' ? o.h : o.w;
      if (o.type === 'door') {
        // 문틀: 양옆 기둥과 위 가로대. 벽 양면으로 살짝 튀어나오고, 그 둘레에 문선을 두른다.
        place(0, jamb, -proud, thick + proud * 2, 0, HEAD_H);
        place(len - jamb, jamb, -proud, thick + proud * 2, 0, HEAD_H);
        place(0, len, -proud, thick + proud * 2, HEAD_H - JAMB_T, HEAD_H);
        place(-casing, casing, -proud, thick + proud * 2, 0, HEAD_H + CASING_W);
        place(len, casing, -proud, thick + proud * 2, 0, HEAD_H + CASING_W);
        place(0, len, -proud, thick + proud * 2, HEAD_H, HEAD_H + CASING_W);
      } else if (o.type === 'window') {
        // 창틀: 유리 둘레를 감싸는 흰 틀. 벽 두께 가운데에 놓는다.
        const sill = o.exterior ? SILL_H : 0, depth = Math.min(thick, SASH_DEPTH / S), t0 = (thick - depth) / 2;
        place(0, len, t0, depth, sill, sill + SASH);
        place(0, len, t0, depth, HEAD_H - SASH, HEAD_H);
        place(0, sash, t0, depth, sill, HEAD_H);
        place(len - sash, sash, t0, depth, sill, HEAD_H);
      }
    }
    // 천장 매입등: 얇은 원판. 사진처럼 보기에서는 이 자리에서 빛이 나온다.
    const lampGeo = new THREE.CylinderGeometry(LAMP_R, LAMP_R, 0.006, 32);
    disposables.push(lampGeo);
    const lampMat = material(new THREE.MeshBasicMaterial({ color: 0xfffdf6 }));
    lampMat.userData.surface = 'lamp';
    const off = stage.content.position;
    stage.lamps = [];
    for (const l of lampSpots(resolved.rooms, S)) {
      const disc = new THREE.Mesh(lampGeo, lampMat);
      disc.position.set(l.x * S, WALL_H - 0.003, l.y * S);
      trim.add(disc);
      stage.lamps.push({ at: new THREE.Vector3(off.x + l.x * S, WALL_H - 0.012, off.z + l.y * S), share: l.share });
    }
    house.add(trim);
    stage.trim = trim;
    showFor(stage, live.current.view === 'walk' && live.current.eye !== null);
    applyLook(stage, live.current.rich, live.current.view === 'walk' && live.current.eye !== null);

    // 다른 평면도이거나 크기가 달라졌을 때만 카메라를 다시 맞춘다(문·창을 고치거나 가구를 옮기는 동안에는 시점 유지).
    const key = `${imageUrl}|${mmPerPx}`;
    if (fittedFor.current !== key) {
      fittedFor.current = key;
      if (view !== 'walk') fitCamera(stage, view);
    }

    return () => {
      house.clear();
      stage.cuts = [];
      stage.planFloor = stage.walkFloor = stage.ceiling = stage.shade = stage.trim = null;
      stage.lamps = [];
      for (const d of disposables) d.dispose();
    };
    // view는 아래 effect가 맡는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageUrl, analysis, resolved, mmPerPx, fixtures, finishes]);

  // 가구: 바뀐 것만 새로 세우고, 나머지는 자리와 각도만 고친다.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const S = mmPerPx / 1000;
    const seen = new Set<string>();
    for (const { placement, furniture } of placed) {
      const dims = furniture.dims;
      if (!dims) continue;
      seen.add(placement.id);
      const asModel = furniture.display === 'model' && furniture.model;
      const key = `${furniture.id}|${asModel ? furniture.model!.generatedAt : 'cutout'}|${dims.width}x${dims.depth}x${dims.height}`;
      let entry = stage.entries.get(placement.id);
      if (!entry || entry.key !== key) {
        if (entry) { stage.furniture.remove(entry.root); entry.built.dispose(); }
        const built = asModel
          ? buildModel(furniture.model!.parts, dims, { map: stage.environment, intensity: 0.3 })
          : buildCutout(dims, `/api/furniture/${furniture.id}/cutout.png`, furniture.cutout);
        // 가구도 그림자를 드리운다. 유리처럼 비치는 부품은 빼고, 누끼 사진 가구는 치수 상자가 대신 드리운다.
        let first = true;
        built.object.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = asModel ? !(mesh.material as THREE.Material).transparent : first;
          mesh.receiveShadow = !!asModel;
          first = false;
        });
        const root = new THREE.Group();
        root.userData.placementId = placement.id;
        root.add(built.object);
        stage.furniture.add(root);
        entry = { key, root, built };
        stage.entries.set(placement.id, entry);
      }
      entry.root.position.set(placement.x * S, (placement.lift ?? 0) / 1000, placement.y * S);
      entry.root.rotation.y = -THREE.MathUtils.degToRad(placement.angle);
    }
    for (const [id, entry] of stage.entries) {
      if (seen.has(id)) continue;
      stage.furniture.remove(entry.root);
      entry.built.dispose();
      stage.entries.delete(id);
    }
  }, [placed, mmPerPx]);

  // 표시: 고른 가구의 테두리와 돌리는 손잡이, 겹침·주의 표시, 주변까지의 거리.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const S = mmPerPx / 1000;
    const trash = stage.overlayTrash;
    const keep = <T extends { dispose(): void }>(t: T) => { trash.push(t); return t; };
    const onFloor = (p: [number, number], y: number) => new THREE.Vector3(p[0] * S, y, p[1] * S);
    stage.handle = null;
    // 팻말은 화면에서 늘 같은 크기로 보이게 한다. 사람 시점은 화각이 넓어서 그만큼 키워야 같은 크기가 된다.
    const half = (fov: number) => Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const labelSize = walking ? half(WALK_FOV) / half(ORBIT_FOV) : 1;

    for (const { placement, footprint: f, state } of placed) {
      const selected = placement.id === selectedId;
      if (!selected && state === 'ok') continue;
      const colour = state === 'ok' ? COLOUR.ok : COLOUR[state];
      const ring = [toPlan(f, -f.hw, -f.hd), toPlan(f, f.hw, -f.hd), toPlan(f, f.hw, f.hd), toPlan(f, -f.hw, f.hd)];
      const line = new THREE.LineLoop(
        keep(new THREE.BufferGeometry().setFromPoints(ring.map((p) => onFloor(p, 0.012)))),
        keep(new THREE.LineBasicMaterial({ color: colour, depthTest: false })),
      );
      line.renderOrder = 5;
      stage.overlay.add(line);
      const fill = new THREE.Mesh(
        keep(new THREE.PlaneGeometry(f.hw * 2 * S, f.hd * 2 * S)),
        keep(new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: state === 'ok' ? 0.12 : 0.3, depthWrite: false })),
      );
      fill.rotation.set(-Math.PI / 2, 0, -THREE.MathUtils.degToRad(f.angle));
      fill.position.set(f.cx * S, 0.008, f.cy * S);
      stage.overlay.add(fill);

      if (selected && editable) {
        const spot = handleSpot(f, S);
        const at = onFloor(toPlan(f, spot.lx, spot.lz), 0.04);
        const stem = new THREE.Line(
          keep(new THREE.BufferGeometry().setFromPoints([onFloor(toPlan(f, f.hw, f.hd), 0.02), onFloor(toPlan(f, spot.lx, spot.lz), 0.02)])),
          keep(new THREE.LineBasicMaterial({ color: COLOUR.ok, depthTest: false })),
        );
        stem.renderOrder = 6;
        const knob = new THREE.Mesh(
          keep(new THREE.SphereGeometry(0.1, 20, 12)),
          keep(new THREE.MeshBasicMaterial({ color: COLOUR.ok, depthTest: false, transparent: true })),
        );
        knob.position.copy(at);
        knob.renderOrder = 9; // 거리 팻말보다 위에 그려서 늘 보이게 한다.
        // 손잡이는 작게 보이지만 잡는 범위는 넉넉하게 둔다(보이지 않는 큰 공).
        const grip = new THREE.Mesh(keep(new THREE.SphereGeometry(0.22, 12, 8)), keep(new THREE.MeshBasicMaterial({ visible: false })));
        grip.position.copy(at);
        stage.overlay.add(stem, knob, grip);
        stage.handle = grip;
      }
    }

    for (const g of guides) {
      if (g.mm < 20) continue; // 붙어 있는 면은 표시하지 않는다.
      const a = onFloor(g.from, 0.03), b = onFloor(g.to, 0.03);
      const line = new THREE.Line(
        keep(new THREE.BufferGeometry().setFromPoints([a, b])),
        keep(new THREE.LineBasicMaterial({ color: COLOUR.ok, depthTest: false })),
      );
      line.renderOrder = 6;
      const label = new THREE.Sprite(keep(new THREE.SpriteMaterial({
        map: labelTexture(stage, `${g.mm.toLocaleString('ko-KR')}mm`), depthTest: false, transparent: true,
        sizeAttenuation: false, // 멀리서 봐도 읽히도록 화면에서 늘 같은 크기로
      })));
      label.scale.set(0.064 * labelSize, 0.024 * labelSize, 1);
      label.position.copy(a).lerp(b, 0.5).setY(0.14);
      label.renderOrder = 8;
      stage.overlay.add(line, label);
    }

    return () => {
      stage.overlay.clear();
      for (const t of trash) t.dispose();
      trash.length = 0;
      stage.handle = null;
    };
  }, [placed, selectedId, guides, editable, mmPerPx, walking]);

  // 시점을 바꾼다: 밖에서 내려다보기 ↔ 방 안에 서서 보기.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const { camera, controls } = stage;
    controls.enabled = !walking;
    camera.fov = walking ? WALK_FOV : ORBIT_FOV;
    camera.near = walking ? 0.05 : 0.1;
    camera.updateProjectionMatrix();
    showFor(stage, walking);
    applyLook(stage, rich, walking);
    if (walking) {
      stage.walk.snap = true;
      stage.walk.pitch = -0.1; // 살짝 내려다본다.
      hostRef.current?.focus({ preventScroll: true }); // 들어가자마자 키보드로 걸을 수 있게
    } else {
      fitCamera(stage, view === 'top' ? 'top' : 'angle');
    }
    // rich는 아래 effect가 맡는다(시점을 되돌리지 않고 표현만 바꾼다).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, viewNonce, walking]);

  // 사진처럼 보기: 켜는 순간의 장면과 시점으로 계산을 시작하고, 끄면 걷어 낸다.
  useEffect(() => {
    const stage = stageRef.current, host = hostRef.current;
    if (!photo || !walking || !stage || !host) return;
    const from = sunDirection(resolved.openings, stage.floorRects);
    let job: PhotoJob | null = null, gone = false;
    startPhoto({
      host, sources: [stage.house, stage.furniture], camera: stage.camera,
      sun: new THREE.Vector3(from.x, from.up, from.y), lamps: stage.lamps,
      onProgress: (text, state) => { if (!gone) live.current.onPhoto(text, state); },
    }).then(
      (made) => { if (gone) made.stop(); else job = made; },
      (error: unknown) => { if (!gone) live.current.onPhoto(error instanceof Error ? error.message : '사진처럼 보기를 시작하지 못했습니다.', 'error'); },
    );
    return () => { gone = true; job?.stop(); };
    // 켜는 순간의 장면만 쓴다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo, walking]);

  // 실감 표현을 켜고 끈다.
  useEffect(() => {
    const stage = stageRef.current;
    if (stage) applyLook(stage, rich, walking);
  }, [rich, walking]);

  const label = walking
    ? '방 안에서 보는 화면. 끌어서 둘러보고, 바닥을 누르거나 W A S D 키로 걸어갑니다. 좌우 화살표 키로 방향을 돌립니다.'
    : editable ? '3D 방. 가구를 끌어서 옮기고, 화살표 키로 조금씩 옮길 수 있습니다.' : undefined;
  return (
    <div
      className={walking ? 'scene3d walk' : 'scene3d'} ref={hostRef}
      tabIndex={editable || walking ? 0 : undefined}
      role={editable || walking ? 'application' : undefined}
      aria-label={label}
      onKeyDown={onKeyDown}
    />
  );
}
