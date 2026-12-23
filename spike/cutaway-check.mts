// 카메라 쪽 벽 낮추기 판정 검사. 사용: npx tsx spike/cutaway-check.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { analyze } from '../src/recognize/core.js';
import { hidesFloor, type Rect } from '../src/view/cutaway';

const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0;
const ok = (name: string, cond: boolean) => { n++; assert.ok(cond, name); console.log('  통과:', name); };

console.log('1) 네모난 방 두 칸 (1픽셀 = 10mm, 벽 높이 2.4m)');
// 가로 8m × 세로 4m 집을 가운데 칸막이로 나눈다. 벽 두께 0.2m.
const S = 0.01, H = 2.4;
const rooms: Rect[] = [{ x: 20, y: 20, w: 390, h: 400 }, { x: 430, y: 20, w: 390, h: 400 }];
const north: Rect = { x: 0, y: 0, w: 840, h: 20 }, south: Rect = { x: 0, y: 420, w: 840, h: 20 };
const west: Rect = { x: 0, y: 0, w: 20, h: 440 }, east: Rect = { x: 820, y: 0, w: 20, h: 440 };
const mid: Rect = { x: 410, y: 20, w: 20, h: 400 };
const low = (piece: Rect, cam: { x: number; y: number; height: number }) => hidesFloor(piece, rooms, cam, S, H);

const se = { x: 1700, y: 1100, height: 12 }; // 남동쪽 위에서 비스듬히
ok('남동쪽에서 보면 남쪽 벽을 낮춘다', low(south, se));
ok('남동쪽에서 보면 동쪽 벽을 낮춘다', low(east, se));
ok('남동쪽에서 봐도 북쪽 벽은 그대로', !low(north, se));
ok('남동쪽에서 봐도 서쪽 벽은 그대로', !low(west, se));
ok('방 사이 칸막이는 뒤에 방이 있으니 낮춘다', low(mid, se));

const nw = { x: -900, y: -700, height: 12 };
ok('반대쪽(북서)에서 보면 북쪽·서쪽 벽을 낮춘다', low(north, nw) && low(west, nw));
ok('반대쪽에서 보면 남쪽·동쪽 벽은 그대로', !low(south, nw) && !low(east, nw));
ok('칸막이는 어느 쪽에서 봐도 낮춘다', low(mid, nw));

const top = { x: 420, y: 220, height: 25 };
ok('바로 위에서 보면 아무 벽도 낮추지 않는다', ![north, south, west, east, mid].some((w) => low(w, top)));

const eastSide = { x: 2200, y: 220, height: 12 }; // 정동쪽
ok('정동쪽에서 보면 동쪽 벽만 낮추고 남·북 벽은 그대로', low(east, eastSide) && !low(north, eastSide) && !low(south, eastSide) && !low(west, eastSide));

const level = { x: 1700, y: 1100, height: 1.5 }; // 벽보다 낮은 카메라
ok('카메라가 벽보다 낮아도 앞쪽 벽은 낮춘다', low(south, level) && low(east, level));
ok('카메라가 낮아도 먼 쪽 벽은 그대로', !low(north, level) && !low(west, level));

console.log('2) 샘플 평면도 (기본 비스듬히 보기 시점)');
for (const [name, id] of [['apt-36.png', '96c6f9d2-bf46-4ffa-8da2-88a35c2f80cc'], ['apt-51.png', '6b53ba0e-6ac8-4ebe-b844-4609abb82cee']] as const) {
  const statePath = path.join(here, '..', 'data', 'projects', id, 'state.json');
  if (!fs.existsSync(statePath)) { console.log(`  건너뜀: ${name} 저장본이 없음`); continue; }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const analysis = analyze(PNG.sync.read(fs.readFileSync(path.join(here, '..', 'samples', name))));
  const resolved = analysis.resolve({ ...state.aiLabels, ...state.edits });
  const m = state.mmPerPx / 1000;
  const floor = resolved.rooms.flatMap((r) => r.rects);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const w of analysis.walls) { x0 = Math.min(x0, w.x); y0 = Math.min(y0, w.y); x1 = Math.max(x1, w.x + w.w); y1 = Math.max(y1, w.y + w.h); }
  // 화면과 같은 방식으로 카메라를 둔다: 집 가운데에서 (1, 1.5, 0.75) 방향.
  const radius = 0.5 * Math.hypot((x1 - x0) * m, H, (y1 - y0) * m);
  const dist = (radius / Math.sin((16 * Math.PI) / 180)) * 1.02, len = Math.hypot(1, 1.5, 0.75);
  const cam = { x: (x0 + x1) / 2 + (dist / len) / m, y: (y0 + y1) / 2 + ((dist * 0.75) / len) / m, height: 0.6 + (dist * 1.5) / len };
  const cut = analysis.walls.filter((w) => hidesFloor(w, floor, cam, m, H));
  console.log(`  ${name}: 벽 ${analysis.walls.length}조각 가운데 ${cut.length}조각을 낮춤`);
  const edge = 3;
  const onEdge = (w: Rect, side: 'L' | 'R' | 'T' | 'B') => (side === 'L' ? w.x <= x0 + edge : side === 'R' ? w.x + w.w >= x1 - edge : side === 'T' ? w.y <= y0 + edge : w.y + w.h >= y1 - edge);
  const long = (w: Rect) => Math.max(w.w, w.h) * m > 1;
  const far = analysis.walls.filter((w) => long(w) && ((onEdge(w, 'L') && w.h > w.w) || (onEdge(w, 'T') && w.w > w.h)));
  const near = analysis.walls.filter((w) => long(w) && ((onEdge(w, 'R') && w.h > w.w) || (onEdge(w, 'B') && w.w > w.h)));
  ok(`${name}: 카메라에서 먼 쪽(왼쪽·위쪽) 긴 외벽 ${far.length}조각은 그대로`, far.length > 0 && far.every((w) => !cut.includes(w)));
  ok(`${name}: 카메라 쪽(오른쪽·아래쪽) 긴 외벽 ${near.length}조각은 낮춤`, near.length > 0 && near.every((w) => cut.includes(w)));
  const above = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 + 1, height: 0.6 + dist };
  const cutTop = analysis.walls.filter((w) => hidesFloor(w, floor, above, m, H)).length;
  console.log(`  ${name}: 위에서 보기 시점에서는 ${cutTop}조각`);
}

console.log(`\n모두 통과 (${n}개)`);
