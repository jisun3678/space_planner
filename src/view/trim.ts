// 방의 마감: 걸레받이가 놓일 자리와 천장 매입등의 자리를 평면도에서 구한다.
// 좌표는 평면도 픽셀(x 오른쪽, y 아래).

export interface Rect { x: number; y: number; w: number; h: number }

/** 벽이 끊긴 곳. walkable이면 바닥이 이어지는 곳(문·통로·발코니 창)이라 걸레받이를 두르지 않는다. */
export interface Gap extends Rect { walkable: boolean }

interface Span { a: number; b: number; openA: boolean; openB: boolean }

/** 구간에서 [from, to]를 뺀다. open이면 잘린 끝을 "문 쪽으로 열린 끝"으로 표시한다. */
function cut(spans: Span[], from: number, to: number, open: boolean): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    if (to <= s.a || from >= s.b) { out.push(s); continue; }
    if (from > s.a) out.push({ a: s.a, b: from, openA: s.openA, openB: open });
    if (to < s.b) out.push({ a: to, b: s.b, openA: open, openB: s.openB });
  }
  return out;
}

/**
 * 걸레받이가 차지하는 바닥 자리(얇은 띠)들.
 * 방을 이루는 칸마다 네 변을 따라가되, 같은 방의 다른 칸과 맞닿은 부분(벽이 아님)과 문·통로 앞은 뺀다.
 * 띠는 방 안쪽으로 thickness만큼 들어오고, 벽 모서리를 감싸도록 끝을 thickness만큼 늘인다(문 쪽 끝은 늘이지 않는다).
 */
export function baseboards(rooms: { rects: Rect[] }[], gaps: Gap[], thickness: number, tol = 3): Rect[] {
  const out: Rect[] = [];
  const t = thickness;
  for (const room of rooms) {
    for (const r of room.rects) {
      // 변마다: 변이 놓인 축의 값(line), 바로 바깥을 짚는 값(probe), 변을 따라가는 구간(lo~hi), 가로 변인지.
      const edges = [
        { across: true, line: r.y, probe: r.y - 1.5, lo: r.x, hi: r.x + r.w, inward: 1 },
        { across: true, line: r.y + r.h, probe: r.y + r.h + 1.5, lo: r.x, hi: r.x + r.w, inward: -1 },
        { across: false, line: r.x, probe: r.x - 1.5, lo: r.y, hi: r.y + r.h, inward: 1 },
        { across: false, line: r.x + r.w, probe: r.x + r.w + 1.5, lo: r.y, hi: r.y + r.h, inward: -1 },
      ];
      for (const e of edges) {
        let spans: Span[] = [{ a: e.lo, b: e.hi, openA: false, openB: false }];
        /** other가 이 변의 바로 바깥을 덮는 구간 */
        const cover = (o: Rect): [number, number] | null => {
          const [p0, p1, q0, q1] = e.across ? [o.y, o.y + o.h, o.x, o.x + o.w] : [o.x, o.x + o.w, o.y, o.y + o.h];
          return e.probe >= p0 - tol && e.probe <= p1 + tol && q1 > e.lo && q0 < e.hi ? [q0, q1] : null;
        };
        for (const other of room.rects) {
          const c = other === r ? null : cover(other);
          if (c) spans = cut(spans, c[0], c[1], false);
        }
        for (const g of gaps) {
          const c = g.walkable ? cover(g) : null;
          if (c) spans = cut(spans, c[0], c[1], true);
        }
        for (const s of spans) {
          const a = s.a - (s.openA ? 0 : t), b = s.b + (s.openB ? 0 : t);
          if (b - a < t * 2) continue;
          const depth = e.inward > 0 ? e.line : e.line - t;
          out.push(e.across ? { x: a, y: depth, w: b - a, h: t } : { x: depth, y: a, w: t, h: b - a });
        }
      }
    }
  }
  return out;
}

const LAMP_GRID_M = 1.8; // 매입등 사이 간격의 기준
const LAMP_MIN_M2 = 3; // 이보다 좁은 칸에는 따로 달지 않는다(방에 그런 칸뿐이면 가장 넓은 칸에 하나).
const LAMP_FAR_M = 1.6; // 다만 좁은 칸(1㎡ 이상)이라도 가장 가까운 등이 이보다 멀면 하나 단다(현관처럼 구석진 곳).

/** 천장 매입등의 자리(평면도 픽셀)와, 등 하나가 맡는 바닥 넓이(㎡). 넓은 칸은 간격을 맞춰 여러 개를 단다. */
export function lampSpots(rooms: { rects: Rect[] }[], metresPerPx: number): { x: number; y: number; share: number }[] {
  const S = metresPerPx, out: { x: number; y: number; share: number }[] = [];
  for (const room of rooms) {
    const big = room.rects.filter((r) => r.w * r.h * S * S >= LAMP_MIN_M2);
    const lit = big.length > 0 ? big : [...room.rects].sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 1);
    const total = room.rects.reduce((sum, r) => sum + r.w * r.h * S * S, 0);
    const cells = lit.map((r) => ({ r, nx: Math.max(1, Math.round((r.w * S) / LAMP_GRID_M)), ny: Math.max(1, Math.round((r.h * S) / LAMP_GRID_M)) }));
    const spots: { x: number; y: number }[] = [];
    for (const { r, nx, ny } of cells) {
      for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) spots.push({ x: r.x + ((i + 0.5) / nx) * r.w, y: r.y + ((j + 0.5) / ny) * r.h });
    }
    // 등이 닿지 않는 구석진 칸에 하나씩 더 단다(넓은 칸부터).
    for (const r of room.rects.filter((v) => !lit.includes(v) && v.w * v.h * S * S >= 1).sort((a, b) => b.w * b.h - a.w * a.h)) {
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      if (spots.every((p) => Math.hypot(p.x - cx, p.y - cy) * S > LAMP_FAR_M)) spots.push({ x: cx, y: cy });
    }
    for (const p of spots) out.push({ ...p, share: total / spots.length });
  }
  return out;
}
