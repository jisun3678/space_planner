// 배치 계산: 가구가 차지하는 자리, 겹침 검사, 벽에 달라붙기, 주변까지의 거리.
// 좌표는 평면도 픽셀(x 오른쪽, y 아래쪽). 화면 코드와 떨어져 있어서 따로 검사할 수 있다.
import type { Candidate, Rect } from '../recognize/core.js';
import type { Dims, Furniture, Part } from '../furniture/types';
import type { Placement } from './types';

const rad = (deg: number) => (deg * Math.PI) / 180;

/** 바닥에서 본 가구 자리(돌아간 직사각형). hw는 가로의 절반, hd는 깊이의 절반. */
export interface Footprint { cx: number; cy: number; hw: number; hd: number; angle: number }

export type Point = [number, number];

export function footprint(p: Placement, dims: Dims, mmPerPx: number): Footprint {
  return { cx: p.x, cy: p.y, hw: dims.width / mmPerPx / 2, hd: dims.depth / mmPerPx / 2, angle: p.angle };
}

/** 가구 기준 좌표(lx 좌우, lz 앞뒤·앞이 +)를 평면도 좌표로. */
export function toPlan(f: Footprint, lx: number, lz: number): Point {
  const c = Math.cos(rad(f.angle)), s = Math.sin(rad(f.angle));
  return [f.cx + lx * c - lz * s, f.cy + lx * s + lz * c];
}

export function corners(f: Footprint, shrink = 0): Point[] {
  const w = Math.max(0, f.hw - shrink), d = Math.max(0, f.hd - shrink);
  return [toPlan(f, -w, -d), toPlan(f, w, -d), toPlan(f, w, d), toPlan(f, -w, d)];
}

const rectCorners = (r: Rect): Point[] => [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];

/** 볼록한 두 도형이 겹치는지(분리축 검사). 맞닿기만 한 것은 겹침으로 보지 않는다. */
function overlaps(a: Point[], b: Point[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
      const nx = y0 - y1, ny = x1 - x0;
      let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
      for (const [x, y] of a) { const t = x * nx + y * ny; amin = Math.min(amin, t); amax = Math.max(amax, t); }
      for (const [x, y] of b) { const t = x * nx + y * ny; bmin = Math.min(bmin, t); bmax = Math.max(bmax, t); }
      if (amax <= bmin || bmax <= amin) return false;
    }
  }
  return true;
}

export const hitsRect = (f: Footprint, r: Rect, shrink = 0) => overlaps(corners(f, shrink), rectCorners(r));
export const hitsFootprint = (a: Footprint, b: Footprint, shrink = 0) => overlaps(corners(a, shrink), corners(b, shrink));

export const isSquare = (angle: number) => Math.abs(((angle % 90) + 90) % 90) < 0.01 || Math.abs((((angle % 90) + 90) % 90) - 90) < 0.01;

/** 0 이상 360 미만으로 정리한다. */
export const normalizeAngle = (angle: number) => ((Math.round(angle * 10) / 10) % 360 + 360) % 360;

/** 손잡이로 돌릴 때: 5도 단위로 움직이고, 45도 배수 근처에서는 딱 맞춘다. */
export function snapAngle(angle: number): number {
  const a = normalizeAngle(angle);
  const near45 = Math.round(a / 45) * 45;
  if (Math.abs(a - near45) <= 4) return normalizeAngle(near45);
  return normalizeAngle(Math.round(a / 5) * 5);
}

/** 가구 중심에서 평면도의 한 점을 바라보는 각도(앞이 그 점을 향하게). */
export const angleToward = (cx: number, cy: number, x: number, y: number) => normalizeAngle((Math.atan2(-(x - cx), y - cy) * 180) / Math.PI);

// ── 입체 겹침(부품 단위) ────────────────────────────────────────────────────

/** 돌아간 상자. c 중심, h 각 축 길이의 절반, u 세 축의 방향(단위 벡터). 단위 mm. */
interface Box { c: number[]; h: number[]; u: number[][] }

const TOUCH_MM = 2; // 이만큼은 맞닿은 것으로 봐준다.

/** 부품의 회전 행렬 열(= 부품의 세 축 방향). three.js 기본 순서(XYZ)와 같다. */
function partAxes(part: Part): number[][] {
  const [x, y, z] = [rad(part.rotation.x), rad(part.rotation.y), rad(part.rotation.z)];
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)];
  return [
    [cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz],
    [-cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz],
    [sy, -sx * cy, cx * cy],
  ];
}

const cache = new WeakMap<Furniture, Box[]>();

/** 가구를 이루는 상자들(가구 기준 좌표, 실제 치수에 맞춘 뒤). 3D 모델이 없으면 전체를 상자 하나로 본다. */
function localBoxes(f: Furniture): Box[] {
  const hit = cache.get(f);
  if (hit) return hit;
  const dims = f.dims!;
  let boxes: Box[];
  if (!f.model || f.display !== 'model') {
    boxes = [{ c: [0, dims.height / 2, 0], h: [dims.width / 2, dims.height / 2, dims.depth / 2], u: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }];
  } else {
    const raw = f.model.parts.map((part) => ({
      c: [part.position.x, part.position.y, part.position.z],
      h: [part.size.x / 2, part.size.y / 2, part.size.z / 2],
      u: partAxes(part),
    }));
    // 화면에 세울 때와 같게: 부품 전체 범위를 치수에 맞춰 늘리고 바닥 가운데로 옮긴다.
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const b of raw) for (let k = 0; k < 3; k++) {
      const reach = Math.abs(b.u[0][k]) * b.h[0] + Math.abs(b.u[1][k]) * b.h[1] + Math.abs(b.u[2][k]) * b.h[2];
      min[k] = Math.min(min[k], b.c[k] - reach); max[k] = Math.max(max[k], b.c[k] + reach);
    }
    const want = [dims.width, dims.height, dims.depth];
    const scale = want.map((v, k) => v / Math.max(max[k] - min[k], 1e-6));
    const origin = [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];
    boxes = raw.map((b) => {
      const straight = b.u.every((axis, i) => Math.abs(axis[i]) > 0.9999);
      return {
        c: b.c.map((v, k) => (v - origin[k]) * scale[k]),
        h: straight ? b.h.map((v, k) => v * scale[k]) : b.h,
        u: b.u,
      };
    });
  }
  cache.set(f, boxes);
  return boxes;
}

/** 가구 기준 상자를 방 좌표(mm)로 옮긴다: 세로축으로 돌리고 놓인 자리로 밀고, 띄운 높이만큼 올린다. */
function placeBox(b: Box, p: Placement, mmPerPx: number): Box {
  const c = Math.cos(rad(p.angle)), s = Math.sin(rad(p.angle));
  const turn = (v: number[]) => [v[0] * c - v[2] * s, v[1], v[0] * s + v[2] * c];
  const centre = turn(b.c);
  return { c: [centre[0] + p.x * mmPerPx, centre[1] + (p.lift ?? 0), centre[2] + p.y * mmPerPx], h: b.h, u: b.u.map(turn) };
}

const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** 돌아간 두 상자가 겹치는지(분리축 15개). */
function boxesOverlap(a: Box, b: Box): boolean {
  const t = [b.c[0] - a.c[0], b.c[1] - a.c[1], b.c[2] - a.c[2]];
  const axes: number[][] = [...a.u, ...b.u];
  for (const ua of a.u) for (const ub of b.u) {
    const n = cross(ua, ub);
    if (dot(n, n) > 1e-8) axes.push(n);
  }
  for (const n of axes) {
    const len = Math.sqrt(dot(n, n));
    const ra = a.h[0] * Math.abs(dot(a.u[0], n)) + a.h[1] * Math.abs(dot(a.u[1], n)) + a.h[2] * Math.abs(dot(a.u[2], n));
    const rb = b.h[0] * Math.abs(dot(b.u[0], n)) + b.h[1] * Math.abs(dot(b.u[1], n)) + b.h[2] * Math.abs(dot(b.u[2], n));
    if (Math.abs(dot(t, n)) >= ra + rb - TOUCH_MM * len) return false;
  }
  return true;
}

/** 두 가구가 입체로 겹치는지. 의자 좌판이 책상 상판 밑으로 들어간 것은 겹침이 아니다. */
export function furnitureOverlap(pa: Placement, fa: Furniture, pb: Placement, fb: Furniture, mmPerPx: number): boolean {
  const a = localBoxes(fa).map((b) => placeBox(b, pa, mmPerPx));
  const b = localBoxes(fb).map((x) => placeBox(x, pb, mmPerPx));
  return a.some((x) => b.some((y) => boxesOverlap(x, y)));
}

// ── 다른 가구 위에 올리기 ────────────────────────────────────────────────────

/** 가장 높이 띄울 수 있는 값(mm) */
export const LIFT_MAX_MM = 3000;

/** 바닥이 이보다 높이 떠 있으면 그 밑으로 사람이 지나다니고 문도 여닫을 수 있다고 본다(mm). */
export const HEAD_CLEAR_MM = 1900;

/** 점들을 감싸는 볼록 도형 */
function hull(points: Point[]): Point[] {
  const pts = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const turn = (o: Point, p: Point, q: Point) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half(pts.reverse())];
}

/**
 * 이 가구 자리 밑에 있는 다른 가구의 윗면 중 가장 높은 곳(mm). 밑에 아무것도 없으면 0.
 * 가구를 다른 가구 위에 올려놓을 때 띄울 높이로 쓴다. 가장자리만 살짝 걸친 것은 세지 않는다.
 */
export function restHeight(item: Placed, others: Placed[], mmPerPx: number): number {
  const mine = corners(item.footprint, 30 / mmPerPx).map(([x, y]): Point => [x * mmPerPx, y * mmPerPx]);
  let top = 0;
  for (const o of others) {
    if (o.placement.id === item.placement.id || !hitsFootprint(item.footprint, o.footprint)) continue;
    for (const local of localBoxes(o.furniture)) {
      const b = placeBox(local, o.placement, mmPerPx);
      const pts: Point[] = [];
      let high = -Infinity;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        const at = [0, 1, 2].map((k) => b.c[k] + sx * b.h[0] * b.u[0][k] + sy * b.h[1] * b.u[1][k] + sz * b.h[2] * b.u[2][k]);
        pts.push([at[0], at[2]]);
        high = Math.max(high, at[1]);
      }
      if (high > top && overlaps(mine, hull(pts))) top = high;
    }
  }
  return Math.round(top);
}

// ── 문제 찾기 ───────────────────────────────────────────────────────────────

export type Issue =
  | { kind: 'wall' }
  | { kind: 'window' }
  | { kind: 'fixture'; name: string }
  | { kind: 'furniture'; other: string }
  | { kind: 'door' };

/** 문 앞에 비워 두어야 하는 깊이(mm) */
export const DOOR_CLEAR_MM = 600;

/** 문 구간을 벽 양쪽으로 넓힌, "문 앞" 영역. */
export function doorZone(door: Candidate, mmPerPx: number): Rect {
  const clear = DOOR_CLEAR_MM / mmPerPx;
  return door.dir === 'h'
    ? { x: door.x, y: door.y - clear, w: door.w, h: door.h + clear * 2 }
    : { x: door.x - clear, y: door.y, w: door.w + clear * 2, h: door.h };
}

export interface Placed { placement: Placement; furniture: Furniture; footprint: Footprint }

/** 붙박이처럼 이름이 있는 장애물 */
export interface Block extends Rect { name: string; /** 바닥에서의 높이(mm). 알면, 그보다 높이 띄운 가구는 겹치지 않는 것으로 본다. */ heightMm?: number }

/** 놓인 가구마다 무엇과 겹치는지 찾는다. 벽·창·붙박이·다른 가구는 겹침, 문 앞은 주의. */
export function findIssues(
  placed: Placed[], walls: Rect[], openings: Candidate[], mmPerPx: number, fixtures: Block[] = [],
): Map<string, Issue[]> {
  const out = new Map<string, Issue[]>();
  const add = (id: string, issue: Issue) => { out.set(id, [...(out.get(id) ?? []), issue]); };
  const shrink = TOUCH_MM / mmPerPx + 0.5; // 벽 인식 오차 반 픽셀은 봐준다.
  const windows = openings.filter((o) => o.type === 'window');
  const doors = openings.filter((o) => o.type === 'door');

  for (const item of placed) {
    const id = item.placement.id;
    if (walls.some((w) => hitsRect(item.footprint, w, shrink))) add(id, { kind: 'wall' });
    else if (windows.some((w) => hitsRect(item.footprint, w, shrink))) add(id, { kind: 'window' });
    const lift = item.placement.lift ?? 0;
    for (const fx of fixtures) if (lift < (fx.heightMm ?? Infinity) && hitsRect(item.footprint, fx, shrink)) add(id, { kind: 'fixture', name: fx.name });
    // 문 위 높이에 걸린 것(벽걸이 에어컨 등)은 문을 여닫는 데 걸리지 않는다.
    if (lift < HEAD_CLEAR_MM && doors.some((d) => hitsRect(item.footprint, doorZone(d, mmPerPx), shrink))) add(id, { kind: 'door' });
  }
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
    const a = placed[i], b = placed[j];
    if (!hitsFootprint(a.footprint, b.footprint)) continue;
    if (!furnitureOverlap(a.placement, a.furniture, b.placement, b.furniture, mmPerPx)) continue;
    add(a.placement.id, { kind: 'furniture', other: b.placement.id });
    add(b.placement.id, { kind: 'furniture', other: a.placement.id });
  }
  return out;
}

/** 겹침이 있으면 'collide', 문 앞 주의만 있으면 'warn'. */
export function severity(issues: Issue[] | undefined): 'ok' | 'warn' | 'collide' {
  if (!issues || issues.length === 0) return 'ok';
  return issues.some((i) => i.kind !== 'door') ? 'collide' : 'warn';
}

// ── 벽에 달라붙기 ───────────────────────────────────────────────────────────

/** 달라붙는 거리(mm) */
export const SNAP_MM = 80;

/**
 * 벽이나 다른 가구의 면 가까이 가면 그 면에 딱 붙인 중심 위치를 돌려준다.
 * 가구가 벽과 나란할 때(각도가 90도 배수)만 동작한다.
 */
export function snapCentre(f: Footprint, walls: Rect[], others: Footprint[], mmPerPx: number): { x: number; y: number } {
  if (!isSquare(f.angle)) return { x: f.cx, y: f.cy };
  const quarter = Math.round(f.angle / 90) % 2 !== 0;
  const hx = quarter ? f.hd : f.hw, hy = quarter ? f.hw : f.hd;
  const reach = SNAP_MM / mmPerPx;
  const blocks: Rect[] = [...walls];
  for (const o of others) {
    if (!isSquare(o.angle)) continue;
    const q = Math.round(o.angle / 90) % 2 !== 0;
    const ox = q ? o.hd : o.hw, oy = q ? o.hw : o.hd;
    blocks.push({ x: o.cx - ox, y: o.cy - oy, w: ox * 2, h: oy * 2 });
  }
  let dx = 0, dy = 0, bestX = reach, bestY = reach;
  const [l, r, t, b] = [f.cx - hx, f.cx + hx, f.cy - hy, f.cy + hy];
  for (const k of blocks) {
    if (k.y < b && k.y + k.h > t) {
      for (const d of [k.x + k.w - l, k.x - r]) if (Math.abs(d) < bestX) { bestX = Math.abs(d); dx = d; }
    }
    if (k.x < r && k.x + k.w > l) {
      for (const d of [k.y + k.h - t, k.y - b]) if (Math.abs(d) < bestY) { bestY = Math.abs(d); dy = d; }
    }
  }
  return { x: f.cx + dx, y: f.cy + dy };
}

// ── 주변까지의 거리 ─────────────────────────────────────────────────────────

/** 거리를 잴 때 막아서는 것 */
export type ObstacleKind = 'wall' | 'window' | 'door' | 'fixture' | 'furniture';
export interface Obstacle { shape: Point[]; kind: ObstacleKind; /** 붙박이나 가구의 이름 */ name?: string }

export const rectObstacle = (r: Rect, kind: ObstacleKind, name?: string): Obstacle => ({ shape: rectCorners(r), kind, name });

export interface Guide {
  side: 'front' | 'back' | 'left' | 'right';
  from: Point;
  to: Point;
  /** 1cm 단위로 맞춘 거리(mm) */
  mm: number;
  /** 맞추기 전의 거리(mm). 간격을 숫자로 정할 때 쓴다. */
  exact: number;
  /** 무엇까지 잰 것인지 */
  kind: ObstacleKind;
  name?: string;
  /** 가장 가까운 것이 붙박이나 가구일 때, 같은 쪽으로 가장 가까운 벽(창·문 포함)까지의 거리(mm, 1cm 단위). */
  wallMm?: number;
}

/** 점 o에서 방향 d(단위 벡터)로 쏜 선이 볼록 도형에 닿는 거리. 안 닿으면 Infinity, 안에서 출발하면 0. */
function rayToPolygon(o: Point, d: Point, poly: Point[]): number {
  let enter = 0, exit = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
    // 시계 방향 꼭짓점(y가 아래) 기준 바깥쪽 법선
    const nx = y1 - y0, ny = x0 - x1;
    const dist = (o[0] - x0) * nx + (o[1] - y0) * ny;
    const speed = d[0] * nx + d[1] * ny;
    if (Math.abs(speed) < 1e-9) { if (dist > 0) return Infinity; continue; }
    const t = -dist / speed;
    if (speed < 0) enter = Math.max(enter, t); else exit = Math.min(exit, t);
    if (enter > exit) return Infinity;
  }
  return enter;
}

const SIDES: { side: Guide['side']; lx: number; lz: number }[] = [
  { side: 'front', lx: 0, lz: 1 }, { side: 'back', lx: 0, lz: -1 }, { side: 'right', lx: 1, lz: 0 }, { side: 'left', lx: -1, lz: 0 },
];

/** 면을 훑을 때 선 사이의 간격(mm). 문 폭보다 훨씬 촘촘해야 문 구멍으로 새지 않는다. */
const SWEEP_STEP_MM = 50;
/** 면의 양 끝은 이만큼 빼고 훑는다(mm). 옆면에 붙은 벽을 앞에 있는 것으로 잘못 재지 않게. */
const SWEEP_INSET_MM = 40;
const isWall = (o: Obstacle) => o.kind === 'wall' || o.kind === 'window' || o.kind === 'door';

/**
 * 가구의 네 면에서 바깥으로, 가장 가까운 것(벽·창·문·붙박이·다른 가구)까지의 거리. 6m 안에 아무것도 없으면 뺀다.
 * 면 전체를 훑어서 가장 가까운 곳을 잰다. 거리가 같으면 면 가운데에 가까운 쪽에 선을 긋는다.
 */
export function clearances(f: Footprint, obstacles: Obstacle[], mmPerPx: number): Guide[] {
  const guides: Guide[] = [];
  const same = 1 / mmPerPx; // 1mm 차이는 같은 거리로 본다.
  for (const { side, lx, lz } of SIDES) {
    const centre = toPlan(f, lx * f.hw, lz * f.hd);
    const far = toPlan(f, lx * (f.hw + 1), lz * (f.hd + 1));
    const d: Point = [far[0] - centre[0], far[1] - centre[1]];
    const half = lx ? f.hd : f.hw; // 이 면의 절반 길이
    const span = Math.max(0, half - Math.min(half * 0.2, SWEEP_INSET_MM / mmPerPx));
    const steps = Math.min(40, Math.ceil((span * mmPerPx) / SWEEP_STEP_MM));
    let best: { dist: number; from: Point; o: Obstacle } | null = null;
    let wall = Infinity;
    // 가운데부터 바깥으로 훑는다. 뚜렷이 더 가까울 때만 바꾸므로 거리가 같으면 가운데 쪽이 남는다.
    for (let i = 0; i <= steps; i++) for (const sign of i ? [1, -1] : [1]) {
      const t = steps ? (sign * span * i) / steps : 0;
      const from = lx ? toPlan(f, lx * f.hw, t) : toPlan(f, t, lz * f.hd);
      for (const o of obstacles) {
        const dist = rayToPolygon(from, d, o.shape);
        if (!best || dist < best.dist - same) best = { dist, from, o };
        if (isWall(o)) wall = Math.min(wall, dist);
      }
    }
    if (!best) continue;
    const exact = best.dist * mmPerPx;
    if (!Number.isFinite(exact) || exact > 6000) continue;
    const round = (mm: number) => Math.round(mm / 10) * 10;
    const guide: Guide = {
      side, from: best.from, to: [best.from[0] + d[0] * best.dist, best.from[1] + d[1] * best.dist],
      mm: round(exact), exact, kind: best.o.kind, name: best.o.name,
    };
    if (!isWall(best.o) && wall * mmPerPx <= 6000) guide.wallMm = round(wall * mmPerPx);
    guides.push(guide);
  }
  return guides;
}

/** 그 면의 간격이 wantMm가 되도록 가구를 그 면 쪽으로(또는 반대로) 옮긴 중심 위치. */
export function moveForGap(f: Footprint, g: Guide, wantMm: number, mmPerPx: number): { x: number; y: number } {
  const { lx, lz } = SIDES.find((s) => s.side === g.side)!;
  const [px, py] = toPlan(f, lx, lz); // 중심에서 그 면 쪽으로 1픽셀
  const step = (g.exact - wantMm) / mmPerPx;
  return { x: f.cx + (px - f.cx) * step, y: f.cy + (py - f.cy) * step };
}

// ── 서 있을 자리(사람 시점) ─────────────────────────────────────────────────

/** 사람이 서 있는 자리와 바라보는 방향. 좌표는 평면도 픽셀, yaw는 가구 각도와 같은 기준(0 = 평면도 아래쪽, 시계 방향). */
export interface Eye { x: number; y: number; yaw: number }

/** 벽이나 붙박이에서 이만큼은 떨어져 선다(mm). 벽에 코를 박고 서지 않게. */
export const STAND_MARGIN_MM = 250;

/** 점이 가구 자리 안에 있는지(margin만큼 넓혀서 본다). */
export function insideFootprint(f: Footprint, x: number, y: number, margin = 0): boolean {
  const c = Math.cos(rad(f.angle)), s = Math.sin(rad(f.angle));
  const dx = x - f.cx, dy = y - f.cy;
  return Math.abs(dx * c + dy * s) < f.hw + margin && Math.abs(-dx * s + dy * c) < f.hd + margin;
}

/** 벽·붙박이에 너무 가까운 점을 margin만큼 떨어진 곳으로 밀어낸다. 좁아서 설 자리가 없으면 null. */
export function standClear(x: number, y: number, blocks: Rect[], margin: number): { x: number; y: number } | null {
  let px = x, py = y;
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (const k of blocks) {
      const l = k.x - margin, r = k.x + k.w + margin, t = k.y - margin, b = k.y + k.h + margin;
      if (px <= l || px >= r || py <= t || py >= b) continue;
      const gaps = [px - l, r - px, py - t, b - py];
      const nearest = gaps.indexOf(Math.min(...gaps));
      if (nearest === 0) px = l; else if (nearest === 1) px = r; else if (nearest === 2) py = t; else py = b;
      moved = true;
    }
    if (!moved) return { x: px, y: py };
  }
  return null;
}

/**
 * 방에 처음 들어설 자리: 벽·붙박이·가구를 피한 곳 중 방 가운데에서 가장 먼 곳(구석)에 서서 방 가운데를 본다.
 * 구석에서 봐야 방이 한눈에 들어온다. 빈 곳이 없으면 방 가운데.
 */
export function firstStand(rects: Rect[], blocks: Rect[], others: Footprint[], mmPerPx: number): Eye {
  let area = 0, cx = 0, cy = 0;
  for (const r of rects) { const a = r.w * r.h; area += a; cx += (r.x + r.w / 2) * a; cy += (r.y + r.h / 2) * a; }
  cx /= area || 1; cy /= area || 1;
  const step = 200 / mmPerPx, margin = (STAND_MARGIN_MM + 100) / mmPerPx;
  let best: { x: number; y: number } | null = null, far = -1;
  for (const r of rects) {
    for (let y = r.y + step / 2; y < r.y + r.h; y += step) for (let x = r.x + step / 2; x < r.x + r.w; x += step) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= far) continue;
      const clear = standClear(x, y, blocks, margin);
      if (!clear || clear.x !== x || clear.y !== y) continue;
      if (others.some((o) => insideFootprint(o, x, y, margin))) continue;
      best = { x, y }; far = d;
    }
  }
  if (!best || far < 1) return { x: cx, y: cy, yaw: 0 };
  return { ...best, yaw: angleToward(best.x, best.y, cx, cy) };
}

/** 한 번에 이보다 멀리 걷지 않는다(mm). 화면이 느려 한 걸음이 커져도 벽을 건너뛰지 않게 잘게 나눠 걷는다. */
export const WALK_STEP_MM = 40;

/**
 * 지금 자리에서 (dx, dy)만큼 걷는다. clear는 설 수 있는 자리면 (벽에서 뗀) 그 자리를, 아니면 null을 돌려준다.
 * 비스듬히 막히면 한쪽 방향으로만 움직여서 벽이나 가구를 따라 미끄러지듯 간다.
 */
export function walkFrom(
  from: { x: number; y: number }, dx: number, dy: number, maxStep: number,
  clear: (x: number, y: number, from: { x: number; y: number }) => { x: number; y: number } | null,
): { x: number; y: number } {
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / maxStep));
  const sx = dx / steps, sy = dy / steps;
  let at = { x: from.x, y: from.y };
  for (let i = 0; i < steps; i++) {
    let next: { x: number; y: number } | null = null;
    for (const [mx, my] of [[sx, sy], [sx, 0], [0, sy]]) {
      if (!mx && !my) continue;
      next = clear(at.x + mx, at.y + my, at);
      if (next) break;
    }
    if (!next) break;
    at = next;
  }
  return at;
}
