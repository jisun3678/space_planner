// 방마다 바닥을 무엇으로 깔지 평면도 그림에서 읽는다(사람 시점용). AI를 쓰지 않는다.
// 평면도에 칠해진 바닥 색이 나무색이면 마루, 회색·흰색 계열이면 타일로 보고, 색도 그 색에 맞춘다.
import type { Rect, Room } from '../recognize/core.js';

export interface Finish {
  kind: 'wood' | 'tile';
  /** 평면도에서 읽은 바닥 색(sRGB, 0~255) */
  colour: [number, number, number];
}

interface Pixels { width: number; height: number; data: Uint8ClampedArray | Uint8Array }

const median = (values: number[]) => {
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
};

/** 색상(도), 채도(0~1), 밝기(0~1) */
export function hsv([r, g, b]: [number, number, number]): { h: number; s: number; v: number } {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max / 255 };
}

/** 나무색인지: 붉은 갈색~노란 갈색 사이의 색상에 채도가 어느 정도 있는 색 */
export function isWood(colour: [number, number, number]): boolean {
  const { h, s, v } = hsv(colour);
  return h >= 8 && h <= 58 && s >= 0.1 && v >= 0.2;
}

/**
 * 방 안의 바닥 색을 읽는다. 방 가장자리(벽 근처)와 붙박이 자리는 빼고, 가운데값을 써서 글자·선의 영향을 줄인다.
 * 읽을 곳이 너무 적으면 null.
 */
export function floorColour(image: Pixels, room: Room, skip: Rect[]): [number, number, number] | null {
  const step = Math.max(2, Math.round(Math.sqrt(room.area) / 60));
  const inset = 3, pad = 2;
  const rs: number[] = [], gs: number[] = [], bs: number[] = [];
  for (const rect of room.rects) {
    for (let y = Math.ceil(rect.y + inset); y < rect.y + rect.h - inset; y += step) {
      for (let x = Math.ceil(rect.x + inset); x < rect.x + rect.w - inset; x += step) {
        if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
        if (skip.some((k) => x >= k.x - pad && x <= k.x + k.w + pad && y >= k.y - pad && y <= k.y + k.h + pad)) continue;
        const i = (y * image.width + x) * 4;
        rs.push(image.data[i]); gs.push(image.data[i + 1]); bs.push(image.data[i + 2]);
      }
    }
  }
  if (rs.length < 12) return null;
  return [median(rs), median(gs), median(bs)];
}

/**
 * 방별 바닥 마감. 평면도에 나무색 바닥이 하나도 없으면(바닥을 칠하지 않은 도면) 읽을 정보가 없는 것이므로
 * 빈 결과를 돌려주고, 부르는 쪽은 모든 방에 기본 마루를 깐다.
 */
export function roomFinishes(image: Pixels, rooms: Room[], skip: Rect[]): Map<number, Finish> {
  const out = new Map<number, Finish>();
  for (const room of rooms) {
    // 방 전체가 붙박이로 덮여 있으면 붙박이를 빼지 않고 읽는다.
    const colour = floorColour(image, room, skip) ?? floorColour(image, room, []);
    if (colour) out.set(room.id, { kind: isWood(colour) ? 'wood' : 'tile', colour });
  }
  if (![...out.values()].some((f) => f.kind === 'wood')) out.clear();
  return out;
}
