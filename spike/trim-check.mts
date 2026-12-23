// 걸레받이·천장등 자리 계산 검사. 사용: npx tsx spike/trim-check.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { analyze } from '../src/recognize/core.js';
import { baseboards, lampSpots, type Gap, type Rect } from '../src/view/trim';

const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0;
const ok = (name: string, cond: boolean, extra = '') => { n++; assert.ok(cond, `${name} ${extra}`); console.log('  통과:', name, extra); };
/** 띠들 가운데 이 점을 덮는 것이 있는지 */
const covers = (list: Rect[], x: number, y: number) => list.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);

console.log('1) 네모난 방과 문');
{
  // 400×300 방. 아래 벽 가운데(150~250)에 문이 있다.
  const room = { rects: [{ x: 100, y: 100, w: 400, h: 300 }] };
  const door: Gap = { x: 250, y: 400, w: 100, h: 20, walkable: true };
  const list = baseboards([room], [door], 4);
  ok('네 벽에 두른다', covers(list, 300, 101) && covers(list, 101, 250) && covers(list, 499, 250) && covers(list, 150, 399));
  ok('문 앞에는 두르지 않는다', !covers(list, 300, 399) && !covers(list, 260, 399) && !covers(list, 340, 399));
  ok('문 옆까지는 온다', covers(list, 245, 399) && covers(list, 355, 399));
  ok('문 쪽 끝은 문 안으로 넘어가지 않는다', list.every((r) => !(r.y > 390 && r.x < 350 && r.x + r.w > 250)));
  ok('방 안쪽으로만 들어온다(두께 4)', list.every((r) => r.x >= 96 && r.y >= 96 && r.x + r.w <= 504 && r.y + r.h <= 404));
  const window: Gap = { x: 200, y: 80, w: 150, h: 20, walkable: false };
  ok('창턱이 있는 창 아래에는 그대로 두른다', covers(baseboards([room], [door, window], 4), 275, 101));
}

console.log('2) ㄱ자 방');
{
  // 큰 칸(100,100 300×300)의 오른쪽 아래에 작은 칸(400,250 150×150)이 붙어 있다.
  const room = { rects: [{ x: 100, y: 100, w: 300, h: 300 }, { x: 400, y: 250, w: 150, h: 150 }] };
  const list = baseboards([room], [], 4);
  ok('두 칸이 맞닿은 곳에는 두르지 않는다', !covers(list, 399, 320) && !covers(list, 401, 320));
  ok('큰 칸의 오른쪽 벽(맞닿지 않은 윗부분)에는 두른다', covers(list, 399, 170));
  ok('작은 칸의 위쪽 벽에 두른다', covers(list, 480, 251));
  ok('튀어나온 벽 모서리를 감싼다', covers(list, 398, 252));
}

console.log('3) 천장등');
{
  const S = 0.01; // 1픽셀 = 10mm
  const one = lampSpots([{ rects: [{ x: 0, y: 0, w: 200, h: 150 }] }], S); // 2×1.5m
  ok('작은 방에는 가운데 하나', one.length === 1 && one[0].x === 100 && one[0].y === 75 && Math.abs(one[0].share - 3) < 1e-9);
  const big = lampSpots([{ rects: [{ x: 0, y: 0, w: 450, h: 320 }] }], S); // 4.5×3.2m
  ok('넓은 방에는 간격을 맞춰 여러 개', big.length === 6, `(${big.length}개)`);
  ok('등 하나가 맡는 넓이를 모두 더하면 방 넓이', Math.abs(big.reduce((s, l) => s + l.share, 0) - 14.4) < 1e-6);
  const tiny = lampSpots([{ rects: [{ x: 0, y: 0, w: 100, h: 100 }, { x: 100, y: 0, w: 60, h: 100 }] }], S);
  ok('좁은 칸뿐인 방은 가장 넓은 칸에 하나', tiny.length === 1 && tiny[0].x === 50);
  // 넓은 칸(4×3m) 위로 멀리 뻗은 좁은 현관 칸(1.2×1.5m)
  const hall = lampSpots([{ rects: [{ x: 0, y: 300, w: 400, h: 300 }, { x: 0, y: 0, w: 120, h: 150 }, { x: 0, y: 150, w: 120, h: 150 }] }], S);
  ok('등에서 먼 구석진 칸에는 하나 더 단다', hall.some((l) => l.y === 75) && hall.length === 5, `(${hall.length}개)`);
  ok('등과 가까운 좁은 칸에는 더 달지 않는다', !hall.some((l) => l.y === 225));
}

console.log('4) 샘플 평면도');
for (const [name, id] of [['apt-36.png', '96c6f9d2-bf46-4ffa-8da2-88a35c2f80cc'], ['apt-51.png', '6b53ba0e-6ac8-4ebe-b844-4609abb82cee']] as const) {
  const statePath = path.join(here, '..', 'data', 'projects', id, 'state.json');
  if (!fs.existsSync(statePath)) { console.log(`  건너뜀: ${name} 저장본이 없음`); continue; }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const analysis = analyze(PNG.sync.read(fs.readFileSync(path.join(here, '..', 'samples', name))));
  const resolved = analysis.resolve({ ...state.aiLabels, ...state.edits });
  const S = state.mmPerPx / 1000, t = 0.012 / S;
  const gaps = resolved.openings.map((o) => ({ ...o, walkable: !(o.type === 'window' && o.exterior) }));
  const list = baseboards(resolved.rooms, gaps, t);
  const length = list.reduce((sum, r) => sum + Math.max(r.w, r.h) * S, 0);
  const lamps = lampSpots(resolved.rooms, S);
  console.log(`  ${name}: 걸레받이 ${list.length}토막, 모두 ${length.toFixed(1)}m / 천장등 ${lamps.length}개`);
  // 문·통로 한가운데(문턱 양쪽 가장자리)에는 걸레받이가 지나가지 않아야 한다.
  const blocked = gaps.filter((g) => g.walkable).filter((g) => {
    const cx = g.x + g.w / 2, cy = g.y + g.h / 2;
    return g.dir === 'h' ? covers(list, cx, g.y - t / 2) || covers(list, cx, g.y + g.h + t / 2) : covers(list, g.x - t / 2, cy) || covers(list, g.x + g.w + t / 2, cy);
  });
  ok(`${name}: 문·통로 앞을 막는 걸레받이가 없다`, blocked.length === 0, `(막힌 곳 ${blocked.length})`);
  const floor = resolved.rooms.flatMap((r) => r.rects);
  const inRoom = (x: number, y: number) => floor.some((r) => x >= r.x - 0.5 && x <= r.x + r.w + 0.5 && y >= r.y - 0.5 && y <= r.y + r.h + 0.5);
  ok(`${name}: 천장등은 모두 방 안에 있다`, lamps.every((l) => inRoom(l.x, l.y)));
}

console.log(`\n모두 통과 (${n}개)`);
