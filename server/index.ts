// API 서버. 평면도의 문·창 판별과 붙박이 찾기, 가구 목록(등록·누끼·3D 변환), 작업 저장을 맡는다.
// API 키는 이 서버만 읽고, 브라우저로는 절대 내려가지 않는다.
import express from 'express';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { AppError, MODEL, readApiKey, sendError } from './env';
import { furniture } from './furniture';
import { project } from './project';
import { fixtures } from './fixtures';

const PORT = 8787;

const Classification = z.object({
  items: z.array(z.object({
    index: z.number().int(),
    type: z.enum(['door', 'window', 'passage', 'none']),
  })),
});

const SYSTEM = `You classify candidate wall gaps on residential floor plan images.

An image-processing step has already traced the walls of a floor plan and found every place where a wall is interrupted. Each such gap is a numbered candidate. Your labels decide how the plan is turned into a 3D model: a "door" or "window" closes the gap (it separates two rooms and gets a door or a window built in it), while "passage" and "none" leave the space open. A wrong "door" or "window" splits one room in two; a missed one merges two rooms.

You receive:
1. The whole floor plan with each candidate outlined in magenta and its number drawn on it. Use this for context: where the gap sits, what is on either side, whether one side is outside the home.
2. One or more sheets of zoomed crops, one crop per candidate, captioned "#<number>". The magenta rectangle marks the gap. The crops are not covered by numbers, so judge the drawing itself from them.

Label every candidate with exactly one type:
- "door": a doorway with a door leaf. Drawing styles vary: a quarter-circle swing arc, a thin leaf drawn at an angle from one end of the gap, a sliding or folding door drawn as thin offset lines, an entrance door.
- "window": a window or glazed sliding door set in the wall. It always shows its frame: thin parallel lines or a light band running along the wall inside its thickness. Often on an exterior wall or between a room and a balcony.
- "passage": a real opening in a wall with no door leaf, such as an open archway between a hall and a living room, or the step between an entrance vestibule and the hall (often drawn as a threshold strip or a change of floor finish with no leaf).
- "none": not an opening in a wall at all. The candidate finder is deliberately generous, so many candidates are just floor area that happens to lie between two wall ends, the space beside a cabinet, or a strip across a room.

Every home has one entrance door in its exterior wall, and it is easy to mistake for a window. Tell them apart by the frame: a gap in the exterior wall whose inside shows only the floor finish running through, with no frame lines along it, is the entrance door. Its leaf may be drawn swung outward beyond the wall as a single thin line, or not drawn at all, and it usually opens into a small tiled vestibule or a hallway rather than into a room or onto a balcony.

Floor plans come from many sources and use different symbols; rely on what the drawing shows around each gap rather than on any single convention. Apart from the entrance door, when a gap shows no door or window symbol, prefer "passage" or "none" over guessing a door.`;

const app = express();
app.use(express.json({ limit: '30mb' }));

app.get('/api/status', (_req, res) => {
  res.json({ hasKey: Boolean(readApiKey()), model: MODEL });
});

app.use('/api/furniture', furniture);
app.use('/api/project', project);
app.use('/api/fixtures', fixtures);

app.post('/api/classify', async (req, res) => {
  const { images, count } = req.body as { images?: unknown; count?: unknown };
  if (!Array.isArray(images) || images.length === 0 || images.some((s) => typeof s !== 'string') || typeof count !== 'number') {
    res.status(400).json({ code: 'bad_request', message: '요청 형식이 올바르지 않습니다.' });
    return;
  }
  const apiKey = readApiKey();
  if (!apiKey) {
    res.status(401).json({ code: 'no_key', message: '.env 파일에 API 키가 없습니다.' });
    return;
  }

  const client = new Anthropic({ apiKey });
  try {
    const message = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      // 요청이 안전 분류기에 걸려 거절되면 다른 모델로 같은 요청을 한 번 더 돌린다.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{
        role: 'user',
        content: [
          ...(images as string[]).map((data) => ({
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: 'image/png' as const, data },
          })),
          {
            type: 'text' as const,
            text: `There are ${count} candidates, numbered 0 to ${count - 1}. The first image is the whole plan; the rest are the crop sheets. Return one entry per candidate.`,
          },
        ],
      }],
      output_config: { effort: 'medium', format: betaZodOutputFormat(Classification) },
    });

    if (message.stop_reason === 'refusal') throw new AppError(422, 'refusal', 'AI가 이 이미지의 판별을 거절했습니다.');
    const parsed = message.parsed_output;
    if (!parsed) throw new AppError(502, 'bad_output', `AI 응답을 해석하지 못했습니다(${message.stop_reason}).`);
    const labels: Record<number, string> = {};
    for (const item of parsed.items) {
      if (item.index >= 0 && item.index < count) labels[item.index] = item.type;
    }
    res.json({
      labels,
      model: message.model,
      usage: { input: message.usage.input_tokens, output: message.usage.output_tokens },
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.listen(PORT, () => {
  console.log(`API 서버: http://localhost:${PORT}  (API 키 ${readApiKey() ? '있음' : '없음 — .env에 넣어 주세요'})`);
});
