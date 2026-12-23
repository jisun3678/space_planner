// 밖에서 내려다볼 때 카메라 쪽 벽 낮추기: 어느 벽 조각이 방 바닥을 가리는지 가린다.
// 좌표는 평면도 픽셀(x 오른쪽, y 아래), 높이와 거리는 미터.

export interface Rect { x: number; y: number; w: number; h: number }

/** 카메라의 자리(평면도 픽셀)와 바닥에서의 높이(미터) */
export interface Viewpoint { x: number; y: number; height: number }

const SAMPLE_M = 0.4; // 벽 조각 위에서 살펴보는 점 사이의 간격
const STEP_M = 0.25; // 벽 뒤로 바닥을 따라가 보는 간격
const NEED = 3; // 이만큼 연달아가 아니어도, 이 수의 점이 방 안이면 "가린다"고 본다(바닥이 0.5m 넘게 가려지는 정도)
const REACH_M = 6; // 카메라가 낮아서 벽 뒤가 끝없이 가려질 때 살펴보는 한계

const inside = (rects: Rect[], x: number, y: number) => rects.some((r) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h);

/**
 * 카메라에서 봤을 때 이 벽 조각이 방 바닥을 가리는지.
 * 벽 위의 점마다 카메라 반대쪽으로 벽이 가리는 길이만큼 따라가 보고, 그 자리가 방 안이면 가리는 것이다.
 * 뒤가 집 밖이거나 다른 벽뿐인 벽(카메라에서 먼 쪽 외벽)은 가리는 것이 없으니 그대로 둔다.
 * metresPerPx는 평면도 1픽셀의 길이(미터).
 */
export function hidesFloor(piece: Rect, rooms: Rect[], cam: Viewpoint, metresPerPx: number, wallHeight: number): boolean {
  const S = metresPerPx;
  const nx = Math.max(1, Math.ceil((piece.w * S) / SAMPLE_M)), ny = Math.max(1, Math.ceil((piece.h * S) / SAMPLE_M));
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const px = piece.x + ((i + 0.5) / nx) * piece.w, py = piece.y + ((j + 0.5) / ny) * piece.h;
    const dx = px - cam.x, dy = py - cam.y, far = Math.hypot(dx, dy);
    if (far < 1e-6) continue;
    // 벽 꼭대기가 바닥을 가리는 길이(닮은꼴 삼각형). 카메라가 벽보다 낮으면 끝없이 가린다.
    const over = cam.height - wallHeight;
    const reach = over > 0.05 ? Math.min(REACH_M, (wallHeight * far * S) / over) : REACH_M;
    let hits = 0;
    for (let t = STEP_M; t <= reach; t += STEP_M) {
      const k = t / S / far;
      if (inside(rooms, px + dx * k, py + dy * k) && ++hits >= NEED) return true;
    }
  }
  return false;
}
