// 평면도에 그려진 붙박이(싱크대·붙박이장·욕실 기구 등). 집의 일부라 옮길 수 없고, 가구를 놓을 때 장애물이 된다.

export const FIXTURE_KINDS = [
  'kitchen_counter', 'sink', 'cooktop', 'refrigerator', 'built_in_closet', 'shoe_cabinet', 'storage_cabinet',
  'bathtub', 'shower', 'toilet', 'washbasin', 'washing_machine', 'boiler_or_ac_unit', 'shaft', 'other',
] as const;
export type FixtureKind = typeof FIXTURE_KINDS[number];

export interface Fixture {
  name: string;
  kind: FixtureKind;
  /** 평면도 이미지 픽셀 좌표의 직사각형 */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 바닥에서의 높이(mm). 평면도에는 높이가 없어서 종류별 일반값이다. */
  heightMm: number;
  /** AI가 무엇인지 확신했는지. false면 추측. */
  sure: boolean;
  /** 장애물로 치고 3D에 세울지. 사용자가 끄고 켤 수 있다. */
  active: boolean;
}

export interface FixtureResult {
  fixtures: Fixture[];
  model: string;
  usage: { input: number; output: number };
}
