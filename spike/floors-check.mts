// 방별 바닥 색 읽기 검사. 사용: npx tsx spike/floors-check.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { analyze, type OpeningType } from '../src/recognize/core.js';
import { hsv, isWood, roomFinishes } from '../src/view/floors';

const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0;
const ok = (name: string, cond: boolean) => { n++; assert.ok(cond, name); console.log('  통과:', name); };

console.log('1) 색 판별');
ok('연한 참나무색은 마루', isWood([209, 190, 168]));
ok('회갈색 마루도 마루', isWood([156, 134, 114]));
ok('회색은 타일', !isWood([150, 150, 150]));
ok('흰색은 타일', !isWood([250, 250, 250]));
ok('푸른 회색은 타일', !isWood([190, 200, 210]));

function survey(name: string, labels?: Record<number, OpeningType>, skip: { x: number; y: number; w: number; h: number }[] = []) {
  const png = PNG.sync.read(fs.readFileSync(path.join(here, '..', 'samples', name)));
  const analysis = analyze(png);
  const rooms = analysis.resolve(labels).rooms;
  const finishes = roomFinishes(png, rooms, skip);
  console.log(`\n${name}: 방 ${rooms.length}개, 읽은 마감 ${finishes.size}개`);
  for (const room of [...rooms].sort((a, b) => b.area - a.area)) {
    const f = finishes.get(room.id);
    const at = `(${Math.round(room.x + room.w / 2)}, ${Math.round(room.y + room.h / 2)})`;
    if (!f) { console.log(`  방 ${room.id} ${at} 넓이 ${room.area}: 기본 마루`); continue; }
    const c = hsv(f.colour);
    console.log(`  방 ${room.id} ${at} 넓이 ${room.area}: ${f.kind === 'wood' ? '마루' : '타일'} rgb(${f.colour.join(', ')}) 색상 ${c.h.toFixed(0)}° 채도 ${c.s.toFixed(2)} 밝기 ${c.v.toFixed(2)}`);
  }
  return { rooms, finishes };
}

console.log('2) 샘플 평면도');
const statePath = path.join(here, '..', 'data', 'project', 'state.json');
const saved = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : null;
const use51 = saved?.name === 'apt-51.png';
const a51 = survey('apt-51.png', use51 ? { ...saved.aiLabels, ...saved.edits } : undefined, use51 ? saved.fixtures ?? [] : []);
const a36 = survey('apt-36.png');

console.log('');
const kinds51 = [...a51.finishes.values()].map((f) => f.kind);
ok('51㎡: 마루 방과 타일 방이 모두 있다', kinds51.includes('wood') && kinds51.includes('tile'));
const biggest = [...a51.rooms].sort((a, b) => b.area - a.area)[0];
ok('51㎡: 가장 넓은 방(거실)은 마루', a51.finishes.get(biggest.id)?.kind === 'wood');
console.log(`36㎡: ${a36.finishes.size === 0 ? '바닥 색 정보가 없어 모든 방에 기본 마루' : '방별 마감을 읽음'}`);
console.log(`모두 통과 (${n}개)`);
