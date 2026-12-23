import { request } from '../api';
import type { Fixture, FixtureResult } from './types';

// AI에 보내는 이미지는 이 크기를 넘지 않게 줄인다(넘으면 API가 알아서 줄여서 좌표가 어긋난다).
const MAX_EDGE = 2400;
const MAX_PIXELS = 3_400_000;

const area = (r: { w: number; h: number }) => r.w * r.h;
const shared = (a: Fixture, b: Fixture) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** 평면도에서 붙박이를 찾는다. 좌표는 평면도 캔버스의 픽셀로 돌려준다. */
export async function detectFixtures(canvas: HTMLCanvasElement): Promise<FixtureResult> {
  const scale = Math.min(1, MAX_EDGE / Math.max(canvas.width, canvas.height), Math.sqrt(MAX_PIXELS / (canvas.width * canvas.height)));
  let sent = canvas;
  if (scale < 1) {
    sent = document.createElement('canvas');
    sent.width = Math.round(canvas.width * scale);
    sent.height = Math.round(canvas.height * scale);
    sent.getContext('2d')!.drawImage(canvas, 0, 0, sent.width, sent.height);
  }
  const result = await request<FixtureResult>('/api/fixtures', 'POST', {
    image: sent.toDataURL('image/png').split(',')[1], width: sent.width, height: sent.height,
  });
  const kx = canvas.width / sent.width, ky = canvas.height / sent.height;
  const all = result.fixtures.map((f) => ({ ...f, x: f.x * kx, y: f.y * ky, w: f.w * kx, h: f.h * ky }));
  // 싱크대 위에 놓인 개수대·쿡탑은 싱크대 상자에 포함돼 있으므로 따로 두지 않는다.
  const counters = all.filter((f) => f.kind === 'kitchen_counter');
  const fixtures = all.filter((f) => !((f.kind === 'sink' || f.kind === 'cooktop') && counters.some((c) => shared(f, c) > area(f) * 0.6)));
  return { ...result, fixtures };
}
