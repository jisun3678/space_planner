// 배치 계산 검사. 사용: npx tsx spike/placement-check.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  angleToward, clearances, corners, findIssues, firstStand, footprint, furnitureOverlap, hitsRect, insideFootprint, moveForGap, rectObstacle, restHeight, severity, snapAngle, snapCentre,
  standClear, walkFrom,
  type Placed,
} from '../src/placement/geometry';
import type { Furniture } from '../src/furniture/types';
import type { Placement } from '../src/placement/types';

const here = path.dirname(fileURLToPath(import.meta.url));
const MM = 10; // 1픽셀 = 10mm 로 둔다.
let n = 0;
const ok = (name: string, cond: boolean) => { n++; assert.ok(cond, name); console.log('  통과:', name); };

function fromSpike(name: string): Furniture {
  const j = JSON.parse(fs.readFileSync(path.join(here, 'furniture-out', `${name}.json`), 'utf8')).furniture;
  return {
    id: name, name: j.name, createdAt: '', dims: j.dimensions, dimensionSource: 'stated_by_user', note: '', display: 'model',
    cutout: { width: 1, height: 1 },
    model: { category: j.category, notes: '', parts: j.parts, generatedAt: '', aiModel: '', tokens: 0, repaired: false },
  };
}
const box = (id: string, w: number, d: number, h: number): Furniture => ({
  id, name: id, createdAt: '', dims: { width: w, depth: d, height: h }, dimensionSource: 'stated_by_user', note: '', display: 'cutout',
  cutout: { width: 1, height: 1 }, model: null,
});
const at = (id: string, f: Furniture, x: number, y: number, angle = 0): Placed => {
  const placement: Placement = { id, furnitureId: f.id, x, y, angle };
  return { placement, furniture: f, footprint: footprint(placement, f.dims!, MM) };
};

console.log('1) 자리와 벽');
const cab = box('cab', 1000, 400, 800); // 100 x 40 px
const wall = { x: 0, y: 0, w: 300, h: 10 }; // 위쪽 가로 벽, 아래 면이 y=10
ok('벽에서 떨어져 있으면 안 겹침', !hitsRect(at('a', cab, 150, 60).footprint, wall));
ok('벽에 딱 붙어 있으면 안 겹침', !hitsRect(at('a', cab, 150, 30).footprint, wall));
ok('벽 안으로 들어가면 겹침', hitsRect(at('a', cab, 150, 25).footprint, wall));
ok('45도로 돌리면 모서리가 벽에 닿아 겹침', hitsRect(at('a', cab, 150, 45, 45).footprint, wall));
ok('45도여도 충분히 떨어지면 안 겹침', !hitsRect(at('a', cab, 150, 70, 45).footprint, wall));

console.log('2) 벽에 달라붙기');
const near = at('a', cab, 150, 35); // 윗면 y=15, 벽 면 y=10 → 50mm 떨어짐
const snapped = snapCentre(near.footprint, [wall], [], MM);
ok('80mm 안이면 벽에 붙음 (y 35 → 30)', snapped.y === 30 && snapped.x === 150);
ok('멀면 그대로', snapCentre(at('a', cab, 150, 60).footprint, [wall], [], MM).y === 60);
ok('대각선 가구는 붙지 않음', snapCentre(at('a', cab, 150, 35, 30).footprint, [wall], [], MM).y === 35);
const turned = at('a', cab, 150, 62, 90); // 90도: 세로로 100px → 윗면 y=12
ok('90도 돌린 가구도 붙음 (y 62 → 60)', snapCentre(turned.footprint, [wall], [], MM).y === 60);

console.log('3) 각도');
ok('43도 → 45도에 맞춤', snapAngle(43) === 45);
ok('37도 → 35도(5도 단위)', snapAngle(37) === 35);
ok('358도 → 0도', snapAngle(358) === 0);
ok('아래쪽을 보면 0도', angleToward(0, 0, 0, 10) === 0);
ok('왼쪽을 보면 90도', angleToward(0, 0, -10, 0) === 90);
ok('위쪽을 보면 180도', angleToward(0, 0, 0, -10) === 180);

console.log('4) 주변까지의 거리');
const g = clearances(at('a', cab, 150, 80).footprint, [rectObstacle(wall, 'wall'), { shape: corners(at('b', cab, 350, 80).footprint), kind: 'furniture', name: '옆 가구' }], MM);
const side = (s: string) => g.find((x) => x.side === s)?.mm;
ok(`뒤쪽 벽까지 500mm (계산 ${side('back')})`, side('back') === 500);
ok(`오른쪽 가구까지 1000mm (계산 ${side('right')})`, side('right') === 1000);
ok('앞·왼쪽은 6m 안에 아무것도 없음', side('front') === undefined && side('left') === undefined);

console.log('5) 가구끼리: 상자');
const a = at('a', cab, 100, 100), b = at('b', cab, 190, 100), c = at('c', cab, 200, 100);
ok('100mm 겹치면 겹침', furnitureOverlap(a.placement, cab, b.placement, cab, MM));
ok('딱 붙으면 안 겹침', !furnitureOverlap(a.placement, cab, c.placement, cab, MM));

console.log('6) 가구끼리: 의자를 책상 밑에 넣기 (부품 단위)');
const desk = fromSpike('desk'), chair = fromSpike('chair');
const deskAt = at('desk', desk, 300, 300); // 책상 앞(앉는 쪽)이 아래(+y)
// 의자는 책상을 마주 보도록 180도. 책상 앞 가장자리는 y = 300 + 35 = 335.
const pulledOut = at('chair', chair, 300, 335 + 40, 180); // 의자 중심이 가장자리에서 400mm 밖
const tuckedIn = at('chair', chair, 300, 335 - 5, 180);   // 좌판이 상판 밑으로 들어감, 등판은 아직 밖
const tooFar = at('chair', chair, 300, 335 - 28, 180);    // 등판이 상판에 부딪힘
ok('빼 둔 의자는 안 겹침', !furnitureOverlap(deskAt.placement, desk, pulledOut.placement, chair, MM));
ok('좌판을 상판 밑에 넣은 의자는 안 겹침', !furnitureOverlap(deskAt.placement, desk, tuckedIn.placement, chair, MM));
ok('너무 밀어 넣어 등판이 상판에 닿으면 겹침', furnitureOverlap(deskAt.placement, desk, tooFar.placement, chair, MM));
const asBox: Furniture = { ...chair, display: 'cutout' };
ok('누끼로 표시하는 의자는 상자 전체로 봐서 겹침', furnitureOverlap(deskAt.placement, desk, at('c2', asBox, 300, 330, 180).placement, asBox, MM));

console.log('7) 문제 찾기');
const door = { index: 0, dir: 'h' as const, exterior: false, guess: 'door' as const, type: 'door' as const, x: 400, y: 0, w: 90, h: 10 };
const win = { ...door, index: 1, type: 'window' as const, x: 600, y: 0, w: 150, h: 10 };
const walls = [{ x: 0, y: 0, w: 400, h: 10 }, { x: 490, y: 0, w: 110, h: 10 }, { x: 750, y: 0, w: 100, h: 10 }];
const issues = findIssues([
  at('free', cab, 150, 200), at('inWall', cab, 150, 20), at('atDoor', cab, 445, 50), at('inWindow', cab, 675, 22),
  deskAt, tuckedIn,
], walls, [door, win], MM);
ok('떨어진 가구는 문제 없음', severity(issues.get('free')) === 'ok');
ok('벽에 들어간 가구는 겹침', severity(issues.get('inWall')) === 'collide' && issues.get('inWall')![0].kind === 'wall');
ok('문 앞 600mm 안은 주의', severity(issues.get('atDoor')) === 'warn');
ok('창에 들어간 가구는 겹침', issues.get('inWindow')!.some((i) => i.kind === 'window'));
ok('책상과 밀어 넣은 의자는 문제 없음', severity(issues.get('desk')) === 'ok' && severity(issues.get('chair')) === 'ok');

console.log('8) 붙박이');
const sinkUnit = { name: '싱크대', x: 100, y: 400, w: 200, h: 60 };
const withFx = findIssues([at('onSink', cab, 200, 440), at('beside', cab, 200, 480)], walls, [door, win], MM, [sinkUnit]);
ok('싱크대 위에 놓으면 겹침(이름 포함)', withFx.get('onSink')?.some((i) => i.kind === 'fixture' && i.name === '싱크대') === true);
ok('싱크대에 딱 붙여 놓으면 문제 없음', severity(withFx.get('beside')) === 'ok');
const toSink = clearances(at('a', cab, 200, 560).footprint, [...walls.map((w) => rectObstacle(w, 'wall')), rectObstacle(sinkUnit, 'fixture', sinkUnit.name)], MM).find((x) => x.side === 'back')?.mm;
ok(`거리도 붙박이까지 잼 (뒤쪽 800mm, 계산 ${toSink})`, toSink === 800);
ok('붙박이 면에도 달라붙음', snapCentre(at('a', cab, 200, 485).footprint, [...walls, sinkUnit], [], MM).y === 480);

console.log('9) 서 있을 자리(사람 시점)');
// 3m x 3m 방: 벽 안쪽 면이 x 10~310, y 10~310
const roomWalls = [{ x: 0, y: 0, w: 320, h: 10 }, { x: 0, y: 310, w: 320, h: 10 }, { x: 0, y: 0, w: 10, h: 320 }, { x: 310, y: 0, w: 10, h: 320 }];
const mid = standClear(160, 160, roomWalls, 25);
ok('방 가운데는 그대로 선다', mid?.x === 160 && mid?.y === 160);
const byWall = standClear(160, 15, roomWalls, 25);
ok('벽에 붙은 자리는 250mm 떨어진 곳으로 밀린다 (y 15 → 35)', byWall?.x === 160 && byWall?.y === 35);
const inCorner = standClear(12, 14, roomWalls, 25);
ok('구석은 두 벽에서 모두 떨어진다', inCorner?.x === 35 && inCorner?.y === 35);
ok('폭 400mm 틈에는 설 자리가 없다', standClear(20, 100, [{ x: 0, y: 0, w: 10, h: 300 }, { x: 50, y: 0, w: 10, h: 300 }], 25) === null);
const diag = at('d', cab, 160, 160, 45).footprint;
ok('돌려 놓은 가구의 안과 밖을 가린다', insideFootprint(diag, 160, 160) && insideFootprint(diag, 190, 190) && !insideFootprint(diag, 190, 130));
const bedBox = at('b', box('bed', 1200, 2000, 400), 80, 120).footprint; // 왼쪽 위 구석을 차지
const start = firstStand([{ x: 10, y: 10, w: 300, h: 300 }], roomWalls, [bedBox], MM);
ok(`처음 서는 자리는 벽·가구에서 떨어진 구석 (${Math.round(start.x)}, ${Math.round(start.y)})`,
  standClear(start.x, start.y, roomWalls, 35)?.x === start.x && !insideFootprint(bedBox, start.x, start.y, 35) && Math.hypot(start.x - 160, start.y - 160) > 100);
ok('방 가운데를 바라본다', Math.abs(start.yaw - angleToward(start.x, start.y, 160, 160)) < 0.01);

console.log('10) 키보드로 걷기');
{
  // 9)의 3m 방. 가운데에 폭 1.2m 가구 하나(침대 상자와 별개).
  const sofa = at('s', box('sofa', 1200, 600, 700), 160, 160).footprint; // x 100~220, y 130~190
  const clear = (x: number, y: number, from: { x: number; y: number }) => {
    const spot = standClear(x, y, roomWalls, 18);
    if (!spot || spot.x < 10 || spot.x > 310 || spot.y < 10 || spot.y > 310) return null;
    if (insideFootprint(sofa, spot.x, spot.y, 10) && !insideFootprint(sofa, from.x, from.y, 10)) return null;
    return spot;
  };
  const open = walkFrom({ x: 60, y: 60 }, 30, 0, 4, clear);
  ok('막힌 것이 없으면 그만큼 간다', Math.abs(open.x - 90) < 1e-6 && open.y === 60);
  const far = walkFrom({ x: 60, y: 60 }, 0, -500, 4, clear);
  ok(`한 걸음이 아주 커도 벽을 건너뛰지 않는다 (y ${far.y})`, far.y >= 28 && far.y <= 60 && far.x === 60);
  const slide = walkFrom({ x: 60, y: 30 }, 40, -40, 4, clear);
  ok(`벽에 비스듬히 걸으면 벽을 따라 미끄러진다 (x ${slide.x.toFixed(0)}, y ${slide.y.toFixed(0)})`, slide.x > 95 && Math.abs(slide.y - 28) < 2.1);
  const blocked = walkFrom({ x: 160, y: 60 }, 0, 200, 4, clear);
  ok(`가구 앞에서 멈춘다 (y ${blocked.y.toFixed(0)})`, blocked.y < 121 && blocked.y > 100);
  const around = walkFrom({ x: 150, y: 100 }, -120, 120, 4, clear);
  ok(`가구에 비스듬히 걸으면 가구를 따라 돌아간다 (x ${around.x.toFixed(0)}, y ${around.y.toFixed(0)})`, !insideFootprint(sofa, around.x, around.y, 10) && around.x < 95 && around.y > 130);
  const out = walkFrom({ x: 160, y: 160 }, 0, -80, 4, clear);
  ok('가구 자리 안에 서 있게 됐을 때는 걸어서 빠져나올 수 있다', !insideFootprint(sofa, out.x, out.y, 10));
  const corner = walkFrom({ x: 40, y: 40 }, -300, -300, 4, clear);
  ok('구석으로 걸으면 구석에서 멈춘다', Math.abs(corner.x - 28) < 0.01 && Math.abs(corner.y - 28) < 0.01);
}

console.log('11) 다른 가구 위에 올리기');
{
  const bed = at('bed', box('bedframe', 1120, 2035, 440), 200, 200);          // x 144~256, y 98.25~301.75 (px)
  const bag = (lift?: number): Placed => {
    const p = at('bag', box('beanbag', 1700, 450, 700), 166.5, 200, 90);     // 침대 위, 길이 방향으로 누움
    if (lift) p.placement.lift = lift;
    return p;
  };
  const issue = (list: Placed[]) => findIssues(list, [], [], MM).get('bag')?.some((i) => i.kind === 'furniture') ?? false;
  ok('바닥 높이 그대로 침대 자리에 놓으면 겹침', issue([bed, bag()]));
  ok('침대 윗면 높이를 찾는다 (440mm)', restHeight(bag(), [bed, bag()], MM) === 440);
  ok('그 높이로 띄우면 겹치지 않는다', !issue([bed, bag(440)]));
  ok('덜 띄우면 여전히 겹침', issue([bed, bag(300)]));
  ok('밑에 아무것도 없으면 0', restHeight(at('bag', box('beanbag', 1700, 450, 700), 600, 600), [bed], MM) === 0);
  const edge = at('bag', box('beanbag', 1700, 450, 700), 277.5, 200, 90); // x 255~300: 침대 가장자리(256)에 10mm만 걸침
  ok('가장자리만 살짝 걸치면 올려놓은 것으로 보지 않는다', restHeight(edge, [bed], MM) === 0);
  const desk = fromSpike('desk');
  const d = at('desk', desk, 200, 200);
  const top = restHeight(at('bag', box('lamp', 200, 200, 300), 200, 200), [d], MM);
  ok(`책상 위는 상판 높이 (${top}mm = 책상 높이 ${desk.dims!.height}mm)`, top === desk.dims!.height);

  // 벽걸이 에어컨: 문 위에 걸면 문 앞 주의가 없고, 붙박이장보다 높으면 겹치지 않는다.
  const door = { x: 100, y: 0, w: 90, h: 10, dir: 'h', type: 'door' } as never;
  const ac = (lift?: number): Placed => {
    const p = at('ac', box('ac', 754, 189, 308), 145, 19.45);
    if (lift) p.placement.lift = lift;
    return p;
  };
  const kinds = (list: Placed[], fixtures: { x: number; y: number; w: number; h: number; name: string; heightMm?: number }[] = []) =>
    (findIssues(list, [], [door], MM, fixtures).get('ac') ?? []).map((i) => i.kind);
  ok('바닥에 두면 문 앞 주의', kinds([ac()]).includes('door'));
  ok('2.1m에 걸면 문 앞 주의 없음', !kinds([ac(2100)]).includes('door'));
  const closet = { x: 100, y: 10, w: 100, h: 60, name: '붙박이장', heightMm: 2000 };
  ok('붙박이장 높이보다 낮으면 겹침', kinds([ac(1500)], [closet]).includes('fixture'));
  ok('붙박이장보다 높이 걸면 겹치지 않음', !kinds([ac(2050)], [closet]).includes('fixture'));
}

console.log('12) 간격: 무엇까지 쟀는지, 문 구멍, 숫자로 간격 정하기');
{
  const W = (x: number, y: number, w: number, h: number) => rectObstacle({ x, y, w, h }, 'wall');
  // 위쪽 벽 가운데(x 120~180)에 문 구멍이 있고, 그 너머 2.1m 뒤에 옆방 벽이 있다.
  const doorway = [W(0, 0, 120, 10), W(180, 0, 120, 10), W(0, -210, 300, 10)];
  const me = at('a', cab, 150, 80); // 뒷면 y=60, 면 가운데 x=150은 문 구멍 앞
  const back = clearances(me.footprint, doorway, MM).find((x) => x.side === 'back')!;
  ok(`문 구멍 앞에서도 옆방 벽이 아니라 이 벽까지 잰다 (500mm, 계산 ${back.mm})`, back.mm === 500 && back.kind === 'wall');

  const whole = clearances(me.footprint, [W(0, 0, 300, 10)], MM).find((x) => x.side === 'back')!;
  ok('거리가 같으면 면 가운데에 선을 긋는다', Math.abs(whole.from[0] - 150) < 1e-6);

  const other: Placed = at('b', cab, 350, 80);
  const withWall = clearances(me.footprint, [
    W(0, 0, 600, 10), W(500, 0, 10, 300), { shape: corners(other.footprint), kind: 'furniture', name: '옆 가구' },
  ], MM);
  const right = withWall.find((x) => x.side === 'right')!;
  ok(`가구에 막히면 그 가구 이름과, 너머 벽까지의 거리도 준다 (1000mm · 벽 3000mm, 계산 ${right.mm} · ${right.wallMm})`,
    right.kind === 'furniture' && right.name === '옆 가구' && right.mm === 1000 && right.wallMm === 3000);
  ok('벽까지 잰 면에는 따로 벽 거리를 붙이지 않는다', withWall.find((x) => x.side === 'back')!.wallMm === undefined);

  // 왼쪽 면이 벽에 붙어 있을 때: 왼쪽은 0, 앞쪽은 그 벽을 앞에 있는 것으로 재지 않는다.
  const hug = clearances(at('a', cab, 60, 100).footprint, [W(0, 0, 10, 300)], MM);
  ok('옆면에 붙은 벽은 그 면에서만 잰다', hug.find((x) => x.side === 'left')?.mm === 0 && hug.find((x) => x.side === 'front') === undefined);

  const moved = moveForGap(me.footprint, back, 50, MM);
  ok(`뒤 간격을 50mm로 정하면 그만큼 벽 쪽으로 간다 (y 80 → ${moved.y})`, moved.x === 150 && Math.abs(moved.y - 35) < 1e-9);

  // 비스듬히 놓인 가구도 정한 간격이 그대로 나온다.
  const tilted = at('a', cab, 150, 120, 30);
  const before = clearances(tilted.footprint, [W(0, 0, 300, 10)], MM).find((x) => x.side === 'back')!;
  const to = moveForGap(tilted.footprint, before, 300, MM);
  const after = clearances({ ...tilted.footprint, cx: to.x, cy: to.y }, [W(0, 0, 300, 10)], MM).find((x) => x.side === 'back')!;
  ok(`30도로 놓인 가구도 정한 간격이 된다 (300mm, 계산 ${after.exact.toFixed(1)})`, Math.abs(after.exact - 300) < 1.5);
}

console.log(`모두 통과 (${n}개)`);
