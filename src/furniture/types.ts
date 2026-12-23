// 가구 한 점의 저장 형식. 서버(data/furniture/<id>/meta.json)와 화면이 같이 쓴다.

/** 실제 크기(mm). width는 앞에서 봤을 때 좌우, depth는 앞뒤, height는 높이. */
export interface Dims { width: number; depth: number; height: number }

export interface Vec3 { x: number; y: number; z: number }

export type Shape = 'box' | 'rounded_box' | 'cylinder' | 'soft';
export type Finish = 'matte' | 'satin' | 'glossy' | 'wood' | 'fabric' | 'metal' | 'glass';

/** 가구를 이루는 도형 하나. 좌표는 mm, x 좌우 · y 위 · z 앞뒤(앞이 +z), 바닥이 y=0. */
export interface Part {
  name: string;
  shape: Shape;
  /** box·rounded_box·soft는 각 축 길이. cylinder는 y가 길이, x·z가 지름. */
  size: Vec3;
  position: Vec3;
  /** 도 단위, 부품 중심 기준 */
  rotation: Vec3;
  /** rounded_box의 모서리 둥글기 */
  radius: number;
  /** soft가 제 무게로 주저앉은 정도(0 빵빵함 ~ 1 푹 퍼짐). 예전에 만든 모델에는 없다. */
  sag?: number;
  color: string;
  finish: Finish;
}

export type DimensionSource = 'stated_by_user' | 'read_from_image' | 'estimated';

export interface FurnitureModel {
  category: string;
  /** AI가 남긴 메모: 무엇을 단순화하거나 추정했는지 */
  notes: string;
  parts: Part[];
  generatedAt: string;
  aiModel: string;
  tokens: number;
  /** 떠 있는 부품이 있어 한 번 고쳐 만들었는지 */
  repaired: boolean;
}

export interface Furniture {
  id: string;
  name: string;
  createdAt: string;
  dims: Dims | null;
  dimensionSource: DimensionSource | null;
  /** 좌석 높이처럼 치수에 덧붙이는 설명 */
  note: string;
  /** 화면에 무엇으로 보여 줄지. model은 3D 모델이 있을 때만 뜻이 있다. */
  display: 'model' | 'cutout';
  /** 누끼 사진의 픽셀 크기 */
  cutout: { width: number; height: number };
  model: FurnitureModel | null;
}

export const DIM_MIN = 10;
export const DIM_MAX = 10000;
export const DEFAULT_NAME = '새 가구';
