export type OpeningType = 'door' | 'window' | 'passage' | 'none';

export interface Rect { x: number; y: number; w: number; h: number }

/** 벽이 끊긴 구간(개구부 후보). 좌표는 원본 이미지 픽셀. */
export interface Candidate extends Rect {
  index: number;
  /** 'h': 가로 벽에 난 구간(길이 방향이 x), 'v': 세로 벽에 난 구간 */
  dir: 'h' | 'v';
  /** 한쪽이 집 바깥인지 */
  exterior: boolean;
  /** 규칙만으로 추정한 종류 */
  guess: OpeningType;
  /** 최종 종류(판별 결과가 있으면 그 값) */
  type: OpeningType;
  /** 여닫이 호를 읽어낸 경우에만: 경첩이 구간의 어느 끝인지, 어느 쪽으로 열리는지 */
  hingeEnd?: 0 | 1;
  swingSide?: 1 | -1;
}

export interface Room extends Rect { id: number; area: number; rects: Rect[] }

export interface Resolved { candidates: Candidate[]; openings: Candidate[]; rooms: Room[] }

export interface Analysis {
  width: number;
  height: number;
  wallColour: number[];
  wallThicknessPx: number;
  walls: Rect[];
  resolve(labels?: Record<number, OpeningType>): Resolved;
}

export function analyze(img: { width: number; height: number; data: Uint8ClampedArray | Uint8Array }): Analysis;
