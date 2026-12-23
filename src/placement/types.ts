import type { OpeningType, Rect } from '../recognize/core.js';
import type { Fixture } from '../fixtures/types';

/** 방에 놓은 가구 한 점. 위치는 평면도 이미지의 픽셀 좌표(가구 중심)라서, 방 크기를 다시 맞춰도 벽과의 상대 위치가 유지된다. */
export interface Placement {
  id: string;
  furnitureId: string;
  x: number;
  y: number;
  /** 위에서 봤을 때 시계 방향 각도(도). 0이면 가구의 앞이 평면도의 아래쪽을 향한다. */
  angle: number;
  /** 바닥에서 띄운 높이(mm). 다른 가구 위에 올리거나 벽에 걸 때 쓴다. 없으면 바닥. */
  lift?: number;
}

/** 저장되는 작업 상태(평면도 한 장 + 판별 결과 + 방 크기 + 배치). 평면도 이미지는 따로 plan.png로 저장한다. */
export interface ProjectState {
  version: 1;
  name: string;
  /** 저장할 때의 후보 구간 수. 인식 방식이 바뀌어 수가 달라지면 저장된 판별은 버린다. */
  candidateCount: number;
  aiLabels: Record<number, OpeningType>;
  edits: Record<number, OpeningType>;
  judge: { model: string; tokens: number } | null;
  mmPerPx: number | null;
  placements: Placement[];
  /** 찾아 둔 붙박이. 아직 찾지 않았으면 null(예전에 저장한 작업에는 이 항목이 없다). */
  fixtures?: Fixture[] | null;
  fixtureJudge?: { model: string; tokens: number } | null;
  /** 평면도에는 안 그려져 있어서 따로 더한 기둥·벽(평면도 픽셀 좌표). 인식한 벽과 똑같이 천장까지 세우고 벽으로 친다. */
  pillars?: Rect[];
}

/** 저장된 작업 목록의 한 줄 */
export interface ProjectInfo {
  id: string;
  /** 평면도 파일 이름 */
  name: string;
  /** 놓아 둔 가구 수 */
  placements: number;
  savedAt: string;
}
