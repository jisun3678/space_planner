// 평면도에 그려진 붙박이를 Claude가 찾아 종류·위치(상자)·높이로 돌려준다.
import express from 'express';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { FIXTURE_KINDS, type Fixture, type FixtureResult } from '../src/fixtures/types';
import { AppError, MODEL, readApiKey, sendError } from './env';

const Found = z.object({
  items: z.array(z.object({
    name: z.string(),
    kind: z.enum(FIXTURE_KINDS),
    x: z.number(), y: z.number(), w: z.number(), h: z.number(),
    heightMm: z.number(),
    blocksFloor: z.boolean(),
    sure: z.boolean(),
  })),
});

const SYSTEM = `You find the built-in fixtures drawn on a residential floor plan image.

The plan is being turned into a 3D room in which people place their own furniture. Walls, doors and windows are already recognised by another step. What is missing is everything that is drawn inside the rooms and is part of the home: kitchen counters with their sink and cooktop, built-in closets and shoe cabinets, storage cabinets, bathroom fixtures, washing machine or boiler spaces, pipe shafts. Each one you report becomes a box standing on the floor in the 3D room and an obstacle that furniture cannot overlap, so its position and size matter as much as its type.

Report every fixture as an axis-aligned rectangle in pixel coordinates of the image exactly as provided: the origin is the top-left corner, x grows to the right, y grows downward; x and y are the rectangle's top-left corner, w and h its size. Trace the outline of the drawn object itself, edge to edge, not a loose box around it. The rectangle is the object's whole footprint on the floor: a counter or cabinet that stands against a wall runs from that wall to its front edge, even where wall cabinets, a backsplash or a shelf are drawn over its back part in a different colour. A fixture that is not a rectangle (an L-shaped counter, a closet that turns a corner) is reported as several rectangles, one per straight run, that meet without overlapping.

Do not report: walls, doors and their swing arcs or leaf lines, windows, dimension lines and numbers, room names and area labels, floor finishes and tile patterns, thresholds, or anything outside the home.

For each item:
- kind: the closest category.
- name: a short Korean name a resident would use, such as "싱크대", "신발장", "붙박이장", "욕조", "변기", "세면대".
- heightMm: its typical height above the floor in millimetres (a base kitchen counter about 870, a full-height closet about 2300, a toilet about 750, a bathtub about 550). A sink or cooktop set into a counter gets the counter's height.
- blocksFloor: true when furniture cannot stand there. False only for things drawn on the floor that take up no floor space, such as an open shower area marked by a floor drain.
- sure: false when you are guessing what the drawn shape is.

Plans come in many drawing styles: rendered with textures, flat colours, or line drawings with dimensions. Rely on what is drawn rather than on where such fixtures usually are.`;

export const fixtures = express.Router();

// body: { image: PNG(base64), width, height } — 좌표는 보낸 이미지의 픽셀 기준으로 돌려준다.
fixtures.post('/', async (req, res) => {
  try {
    const { image, width, height } = req.body as { image?: unknown; width?: unknown; height?: unknown };
    if (typeof image !== 'string' || !image || typeof width !== 'number' || typeof height !== 'number' || width < 1 || height < 1) {
      throw new AppError(400, 'bad_request', '요청 형식이 올바르지 않습니다.');
    }
    const apiKey = readApiKey();
    if (!apiKey) throw new AppError(401, 'no_key', '.env 파일에 API 키가 없습니다.');

    const message = await new Anthropic({ apiKey }).beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      // 요청이 안전 분류기에 걸려 거절되면 다른 모델로 같은 요청을 한 번 더 돌린다.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } },
          { type: 'text', text: `The image is ${width} pixels wide and ${height} pixels high. List the built-in fixtures.` },
        ],
      }],
      output_config: { effort: 'medium', format: betaZodOutputFormat(Found) },
    });
    if (message.stop_reason === 'refusal') throw new AppError(422, 'refusal', 'AI가 이 이미지에서 붙박이 찾기를 거절했습니다.');
    if (!message.parsed_output) throw new AppError(502, 'bad_output', `AI 응답을 해석하지 못했습니다(${message.stop_reason}).`);

    // 이미지 밖으로 나간 부분은 잘라 내고, 너무 작은 것은 버린다.
    const list: Fixture[] = [];
    for (const it of message.parsed_output.items) {
      if (![it.x, it.y, it.w, it.h, it.heightMm].every(Number.isFinite)) continue;
      const x0 = Math.max(0, it.x), y0 = Math.max(0, it.y);
      const x1 = Math.min(width, it.x + it.w), y1 = Math.min(height, it.y + it.h);
      if (x1 - x0 < 4 || y1 - y0 < 4) continue;
      list.push({
        name: it.name.trim().slice(0, 30) || '붙박이',
        kind: it.kind,
        x: x0, y: y0, w: x1 - x0, h: y1 - y0,
        heightMm: Math.min(3000, Math.max(20, Math.round(it.heightMm))),
        sure: it.sure,
        active: it.blocksFloor,
      });
    }
    const result: FixtureResult = {
      fixtures: list,
      model: message.model,
      usage: { input: message.usage.input_tokens, output: message.usage.output_tokens },
    };
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});
