// 평면도 이미지(RGBA 픽셀) → 벽 / 개구부(문·창) / 방.
// 순수 JS(ES 모듈). 입력은 canvas ImageData와 같은 모양({ width, height, data: RGBA })이다.
// 전제: 벽이 "단색으로 채워진 굵은 띠"로 그려진 평면도, 벽은 가로·세로 방향.

// analyze()는 무거운 계산(벽, 격자, 후보 구간)을 한 번만 하고, resolve(labels)는 판별 결과를 받아
// 문·창과 방 구획을 가볍게 다시 계산한다. 사용자가 구간 종류를 바꿀 때마다 resolve만 다시 부른다.
export function analyze(img) {
  const W = img.width, H = img.height, d = img.data, N = W * H;

  // ---------- 형태학 연산(상자 커널, 누적합) ----------
  function pass(src, r, horizontal, dilate) {
    const out = new Uint8Array(N);
    const len = horizontal ? W : H, lines = horizontal ? H : W;
    const pre = new Int32Array(len + 1);
    for (let l = 0; l < lines; l++) {
      for (let k = 0; k < len; k++) pre[k + 1] = pre[k] + src[horizontal ? l * W + k : k * W + l];
      for (let k = 0; k < len; k++) {
        const lo = Math.max(0, k - r), hi = Math.min(len - 1, k + r);
        const s = pre[hi + 1] - pre[lo];
        out[horizontal ? l * W + k : k * W + l] = dilate ? (s > 0 ? 1 : 0) : (s === hi - lo + 1 ? 1 : 0);
      }
    }
    return out;
  }
  const dilate = (m, r) => pass(pass(m, r, true, true), r, false, true);
  const erode = (m, r) => pass(pass(m, r, true, false), r, false, false);
  const count = (m) => { let c = 0; for (let i = 0; i < N; i++) c += m[i]; return c; };

  // ---------- 1. 벽 색 찾기: 무채색이면서 어둡고, 깎아내도 가장 많이 남는(=굵은) 색 ----------
  const bins = new Map();
  for (let p = 0; p < N; p++) {
    const r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx - mn > 28 || mx > 200) continue;
    const key = (r >> 3) << 10 | (g >> 3) << 5 | (b >> 3);
    let e = bins.get(key);
    if (!e) bins.set(key, e = [0, 0, 0, 0]);
    e[0]++; e[1] += r; e[2] += g; e[3] += b;
  }
  const cands = [...bins.values()].sort((a, b) => b[0] - a[0]).slice(0, 8);
  if (!cands.length) throw new Error('벽으로 볼 만한 색을 찾지 못했습니다.');
  const TOL = 16;
  function colourMask(c) {
    const m = new Uint8Array(N);
    for (let p = 0; p < N; p++) {
      if (Math.abs(d[p * 4] - c[0]) <= TOL && Math.abs(d[p * 4 + 1] - c[1]) <= TOL && Math.abs(d[p * 4 + 2] - c[2]) <= TOL) m[p] = 1;
    }
    return m;
  }
  const er = Math.max(3, Math.round(Math.min(W, H) / 250));
  // 굵게 남는 색이 여럿이면(회색빛 바닥재 등) 그중 가장 어두운 색을 벽으로 본다.
  const scored = cands.map((c) => {
    const col = [c[1] / c[0], c[2] / c[0], c[3] / c[0]];
    const m = colourMask(col);
    return { col, m, score: count(erode(m, er)) };
  });
  const topScore = Math.max(...scored.map((s) => s.score));
  const best = scored
    .filter((s) => s.score > 0 && s.score >= topScore * 0.15)
    .sort((a, b) => (a.col[0] + a.col[1] + a.col[2]) - (b.col[0] + b.col[1] + b.col[2]))[0];
  if (!best) throw new Error('벽으로 볼 만한 굵은 영역을 찾지 못했습니다.');
  const wallColour = best.col.map(Math.round);

  // ---------- 2. 마스크 정리 ----------
  // 닫기: 벽 위를 지나는 치수선·글자 구멍 메우기 / 열기: 가는 선(문 호, 창틀, 글자) 제거
  let mask = erode(dilate(best.m, 3), 3);
  mask = dilate(erode(mask, 4), 4);
  // 작은 덩어리 제거
  {
    const label = new Int32Array(N), stack = new Int32Array(N);
    const minDim = Math.max(W, H) * 0.02;
    let next = 0;
    for (let s = 0; s < N; s++) {
      if (!mask[s] || label[s]) continue;
      next++;
      let top = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
      const members = [];
      stack[top++] = s; label[s] = next;
      while (top) {
        const p = stack[--top];
        members.push(p);
        const x = p % W, y = (p - x) / W;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = next; stack[top++] = p - 1; }
        if (x < W - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = next; stack[top++] = p + 1; }
        if (y > 0 && mask[p - W] && !label[p - W]) { label[p - W] = next; stack[top++] = p - W; }
        if (y < H - 1 && mask[p + W] && !label[p + W]) { label[p + W] = next; stack[top++] = p + W; }
      }
      if (Math.max(x1 - x0, y1 - y0) < minDim) for (const p of members) mask[p] = 0;
    }
  }

  // ---------- 3. 벽 두께 추정 ----------
  // 벽 픽셀마다 "그 픽셀을 지나는 가로 런과 세로 런 중 짧은 쪽"이 그 자리의 벽 두께다
  // (모서리·교차부만 예외). 그 값의 75퍼센타일을 두꺼운 벽의 두께로 쓴다.
  const hRun = new Int32Array(N), vRun = new Int32Array(N);
  for (let y = 0; y < H; y++) {
    let start = -1;
    for (let x = 0; x <= W; x++) {
      if (x < W && mask[y * W + x]) { if (start < 0) start = x; continue; }
      if (start >= 0) { for (let k = start; k < x; k++) hRun[y * W + k] = x - start; start = -1; }
    }
  }
  for (let x = 0; x < W; x++) {
    let start = -1;
    for (let y = 0; y <= H; y++) {
      if (y < H && mask[y * W + x]) { if (start < 0) start = y; continue; }
      if (start >= 0) { for (let k = start; k < y; k++) vRun[k * W + x] = y - start; start = -1; }
    }
  }
  const hist = new Int32Array(Math.max(W, H) + 1);
  let wallPx = 0;
  for (let p = 0; p < N; p++) if (mask[p]) { hist[Math.min(hRun[p], vRun[p])]++; wallPx++; }
  if (!wallPx) throw new Error('벽을 찾지 못했습니다.');
  let thick = 0;
  for (let L = 0, acc = 0; L < hist.length; L++) {
    acc += hist[L];
    if (acc >= wallPx * 0.75) { thick = L; break; }
  }

  // ---------- 4. 격자 맞춤: 벽 경계가 몰려 있는 x, y 좌표만 뽑아 직각 격자를 만든다 ----------
  function edgeLines(horizontalAxis) {
    const len = horizontalAxis ? W : H, other = horizontalAxis ? H : W;
    const cnt = new Int32Array(len);
    for (let k = 1; k < len; k++) {
      let c = 0;
      for (let o = 0; o < other; o++) {
        const a = horizontalAxis ? mask[o * W + k] : mask[k * W + o];
        const b = horizontalAxis ? mask[o * W + k - 1] : mask[(k - 1) * W + o];
        if (a !== b) c++;
      }
      cnt[k] = c;
    }
    // 가장 얇은 벽의 끝면(벽 두께만큼의 짧은 경계)도 잡혀야 하므로 작게 둔다.
    const minEdge = Math.max(6, Math.round(Math.min(W, H) * 0.006));
    const lines = [0];
    let k = 1;
    while (k < len) {
      if (cnt[k] < minEdge) { k++; continue; }
      let sum = 0, wsum = 0, last = k;
      while (k < len && k - last <= 2) {
        if (cnt[k] >= minEdge) { sum += cnt[k] * k; wsum += cnt[k]; last = k; }
        k++;
      }
      lines.push(Math.round(sum / wsum));
    }
    lines.push(len);
    return [...new Set(lines)].sort((a, b) => a - b);
  }
  const xs = edgeLines(true), ys = edgeLines(false);
  const nx = xs.length - 1, ny = ys.length - 1;

  const integ = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let rowSum = 0;
    for (let x = 0; x < W; x++) {
      rowSum += mask[y * W + x];
      integ[(y + 1) * (W + 1) + x + 1] = integ[y * (W + 1) + x + 1] + rowSum;
    }
  }
  const boxSum = (x0, y0, x1, y1) =>
    integ[y1 * (W + 1) + x1] - integ[y0 * (W + 1) + x1] - integ[y1 * (W + 1) + x0] + integ[y0 * (W + 1) + x0];

  const wall = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const area = (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j]);
    if (boxSum(xs[i], ys[j], xs[i + 1], ys[j + 1]) > area * 0.5) wall[j * nx + i] = 1;
  }

  // 격자 칸 → 직사각형 묶음(가로로 잇고, 같은 구간이 이어지면 세로로 합침)
  function cellsToRects(isOn) {
    const rects = [], open = new Map();
    for (let j = 0; j <= ny; j++) {
      const seen = new Set();
      if (j < ny) {
        let i = 0;
        while (i < nx) {
          if (!isOn(i, j)) { i++; continue; }
          const i1 = i;
          while (i < nx && isOn(i, j)) i++;
          const key = i1 + ':' + i;
          seen.add(key);
          if (!open.has(key)) open.set(key, { i1, i2: i, j1: j });
        }
      }
      for (const [key, r] of [...open]) {
        if (seen.has(key)) continue;
        rects.push({ x: xs[r.i1], y: ys[r.j1], w: xs[r.i2] - xs[r.i1], h: ys[j] - ys[r.j1] });
        open.delete(key);
      }
    }
    return rects;
  }
  const walls = cellsToRects((i, j) => wall[j * nx + i] === 1);

  // ---------- 5. 벽이 끊긴 구간(개구부 후보) ----------
  // 양 끝이 벽이고, 폭(벽 두께 방향)이 벽 두께 수준이며, 양옆이 트인 빈 구간.
  // 후보는 넉넉하게 뽑는다. 문·창·통로·잡음을 가리는 일은 다음 단계(판별)의 몫이다.
  const maxThick = thick * 1.6, minThick = Math.max(5, thick * 0.12), minLen = thick * 0.9, maxLen = thick * 10;
  let gaps = [];
  function findGaps(alongX) {
    const nA = alongX ? nx : ny, nB = alongX ? ny : nx;
    const A = alongX ? xs : ys, B = alongX ? ys : xs;
    const at = (a, b) => (alongX ? wall[b * nx + a] : wall[a * nx + b]);
    const active = new Map();
    for (let b = 0; b <= nB; b++) {
      const seen = new Set();
      if (b < nB) {
        let a = 0;
        while (a < nA) {
          if (at(a, b)) { a++; continue; }
          const a1 = a;
          while (a < nA && !at(a, b)) a++;
          if (a1 === 0 || a === nA) continue; // 이미지 가장자리에 닿으면 벽 사이 구간이 아님
          const key = a1 + ':' + a;
          seen.add(key);
          if (!active.has(key)) active.set(key, { a1, a2: a, b1: b });
        }
      }
      for (const [key, g] of [...active]) {
        if (seen.has(key)) continue;
        active.delete(key);
        gaps.push({ alongX, a1: g.a1, a2: g.a2, b1: g.b1, b2: b });
      }
    }
  }
  findGaps(true);
  findGaps(false);

  // 격자선 때문에 둘로 쪼개진 같은 구간을 합친다(맞닿아 있고 길이 방향으로 거의 겹칠 때).
  const coord = (g) => {
    const A = g.alongX ? xs : ys, B = g.alongX ? ys : xs;
    return { lo: A[g.a1], hi: A[g.a2], t0: B[g.b1], t1: B[g.b2] };
  };
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let i = 0; i < gaps.length; i++) for (let j = 0; j < gaps.length; j++) {
      const p = gaps[i], q = gaps[j];
      if (i === j || p.alongX !== q.alongX || p.b2 !== q.b1) continue;
      const cp = coord(p), cq = coord(q);
      const overlap = Math.min(cp.hi, cq.hi) - Math.max(cp.lo, cq.lo);
      if (overlap < 0.8 * Math.max(cp.hi - cp.lo, cq.hi - cq.lo)) continue;
      if (cq.t1 - cp.t0 > maxThick) continue;
      gaps[i] = { alongX: p.alongX, a1: Math.max(p.a1, q.a1), a2: Math.min(p.a2, q.a2), b1: p.b1, b2: q.b2 };
      gaps.splice(j, 1);
      merged = true;
      break outer;
    }
  }

  const cellAt = (g, a, b) => (g.alongX ? b * nx + a : a * nx + b);
  gaps = gaps.filter((g) => {
    const c = coord(g), len = c.hi - c.lo, th = c.t1 - c.t0;
    if (th > maxThick || th < minThick || len < minLen || len > maxLen || len < th * 1.3) return false;
    // 양옆(벽 두께 방향 바깥)이 트여 있어야 한다. 한쪽이 막혀 있으면 움푹 들어간 벽일 뿐.
    const nB = g.alongX ? ny : nx, A = g.alongX ? xs : ys;
    const freeSide = (bb) => {
      if (bb < 0 || bb >= nB) return true;
      let free = 0;
      for (let a = g.a1; a < g.a2; a++) if (!wall[cellAt(g, a, bb)]) free += A[a + 1] - A[a];
      return free > len * 0.6;
    };
    return freeSide(g.b1 - 1) && freeSide(g.b2);
  });

  // ---------- 6. 빈 칸 채우기: 주어진 구간들을 막고 구획을 나눈다 ----------
  function partition(blockGaps) {
    const blocked = new Uint8Array(nx * ny);
    for (const g of blockGaps) {
      for (let b = g.b1; b < g.b2; b++) for (let a = g.a1; a < g.a2; a++) blocked[cellAt(g, a, b)] = 1;
    }
    const comp = new Int32Array(nx * ny), outside = new Set(), rooms = [];
    let cid = 0;
    for (let s = 0; s < nx * ny; s++) {
      if (wall[s] || blocked[s] || comp[s]) continue;
      cid++;
      const q = [s];
      comp[s] = cid;
      let area = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, touchesEdge = false;
      while (q.length) {
        const c = q.pop(), i = c % nx, j = (c - i) / nx;
        area += (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j]);
        x0 = Math.min(x0, xs[i]); x1 = Math.max(x1, xs[i + 1]);
        y0 = Math.min(y0, ys[j]); y1 = Math.max(y1, ys[j + 1]);
        if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) touchesEdge = true;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ni = i + di, nj = j + dj;
          if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
          const n = nj * nx + ni;
          if (wall[n] || blocked[n] || comp[n]) continue;
          comp[n] = cid;
          q.push(n);
        }
      }
      if (touchesEdge) { outside.add(cid); continue; }
      const id = cid;
      rooms.push({ id, area, x: x0, y: y0, w: x1 - x0, h: y1 - y0, rects: cellsToRects((i, j) => comp[j * nx + i] === id) });
    }
    return { comp, outside, rooms };
  }

  // 바깥과 닿는 구간인지: 후보를 전부 막았을 때 한쪽이 바깥 영역이면 외벽에 난 구간이다.
  {
    const { comp, outside } = partition(gaps);
    const nA = (g) => (g.alongX ? nx : ny), nB = (g) => (g.alongX ? ny : nx);
    for (const g of gaps) {
      g.exterior = false;
      for (let a = g.a1; a < g.a2; a++) for (const b of [g.b1 - 1, g.b2]) {
        if (b < 0 || b >= nB(g) || a >= nA(g)) { g.exterior = true; continue; }
        if (outside.has(comp[cellAt(g, a, b)])) g.exterior = true;
      }
    }
  }

  // ---------- 7. 구간별 특징과 종류 ----------
  const nearWall = dilate(mask, 3);
  const lum = (x, y) => {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return 255;
    const p = (y * W + x) * 4;
    return (d[p] + d[p + 1] + d[p + 2]) / 3;
  };
  // 여닫이 호: 반지름 R 위치에 주변보다 뚜렷하게 어두운 가는 선이 있는지
  function onThinDarkLine(hx, hy, ux, uy, R) {
    const px = Math.round(hx + ux * R), py = Math.round(hy + uy * R);
    if (px < 0 || py < 0 || px >= W || py >= H || nearWall[py * W + px]) return false;
    let dark = 255;
    for (let k = -2; k <= 2; k++) dark = Math.min(dark, lum(hx + ux * (R + k), hy + uy * (R + k)));
    return dark <= lum(hx + ux * (R - 7), hy + uy * (R - 7)) - 25 && dark <= lum(hx + ux * (R + 7), hy + uy * (R + 7)) - 25;
  }
  const openings = gaps.map((g, index) => {
    const c = coord(g);
    const o = g.alongX
      ? { index, dir: 'h', x: c.lo, y: c.t0, w: c.hi - c.lo, h: c.t1 - c.t0 }
      : { index, dir: 'v', x: c.t0, y: c.lo, w: c.t1 - c.t0, h: c.hi - c.lo };
    o.exterior = g.exterior;

    let white = 0, total = 0;
    for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) {
      const p = (y * W + x) * 4;
      total++;
      if (Math.min(d[p], d[p + 1], d[p + 2]) >= 232) white++;
    }
    const whiteFrac = white / total;

    // 경첩 위치(구간의 양 끝) × 열리는 쪽(벽의 양쪽) × 반지름 × 경첩 깊이를 모두 시험
    const len = c.hi - c.lo;
    let arc = { score: 0 };
    for (const hingeEnd of [0, 1]) for (const side of [-1, 1]) {
      for (const depth of [0, 0.5, 1]) for (let R = len * 0.8; R <= len * 1.1; R += 2) {
        let hx, hy, cx, cy, ox, oy;
        if (o.dir === 'h') {
          hx = hingeEnd ? o.x + o.w : o.x; hy = o.y + o.h * depth;
          cx = hingeEnd ? -1 : 1; cy = 0; ox = 0; oy = side;
        } else {
          hy = hingeEnd ? o.y + o.h : o.y; hx = o.x + o.w * depth;
          cy = hingeEnd ? -1 : 1; cx = 0; oy = 0; ox = side;
        }
        let hit = 0, n = 0;
        for (let deg = 10; deg <= 80; deg += 2.5) {
          const t = deg * Math.PI / 180;
          n++;
          if (onThinDarkLine(hx, hy, Math.cos(t) * cx + Math.sin(t) * ox, Math.cos(t) * cy + Math.sin(t) * oy, R)) hit++;
        }
        if (hit / n > arc.score) arc = { score: hit / n, hingeEnd, side };
      }
    }
    if (arc.score >= 0.7) { o.hingeEnd = arc.hingeEnd; o.swingSide = arc.side; }

    // 규칙만으로 추정한 종류. 도면 양식에 따라 틀릴 수 있어서 판별 결과(labels)가 있으면 그쪽을 따른다.
    o.guess = arc.score >= 0.7 ? 'door' : (whiteFrac >= 0.5 || o.exterior) ? 'window' : 'passage';
    return o;
  });

  // ---------- 8. 판별 결과 적용: 문·창만 막고 방을 나눈다(문짝 없는 통로는 한 공간으로 본다) ----------
  // labels: 후보 번호 → 'door' | 'window' | 'passage' | 'none'
  function resolve(labels) {
    const candidates = openings.map((o) => ({ ...o, type: (labels && labels[o.index]) || o.guess }));
    const isSolid = (o) => o.type === 'door' || o.type === 'window';
    const { rooms } = partition(gaps.filter((g, i) => isSolid(candidates[i])));
    return { candidates, openings: candidates.filter(isSolid), rooms };
  }

  return { width: W, height: H, wallColour, wallThicknessPx: thick, walls, resolve };
}
