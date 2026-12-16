// API 서버. 하는 일은 하나: 후보 구간 시트(이미지)를 Claude에게 보여 주고 번호별 판별을 받아 오는 것.
// API 키는 이 서버만 읽고, 브라우저로는 절대 내려가지 않는다.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8787;
const MODEL = 'claude-opus-5-5';

/** .env를 요청 때마다 다시 읽는다. 키를 저장한 뒤 서버를 다시 켤 필요가 없다. */
function readApiKey(): string | undefined {
  let text: string;
  try {
    text = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
  } catch {
    return undefined;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*ANTHROPIC_API_KEY\s*=\s*(.*)$/);
    if (!m) continue;
    const value = m[1].trim().replace(/^["']|["']$/g, '');
    if (value) return value;
  }
  return undefined;
}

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

    if (message.stop_reason === 'refusal') {
      res.status(422).json({ code: 'refusal', message: 'AI가 이 이미지의 판별을 거절했습니다.' });
      return;
    }
    const parsed = message.parsed_output;
    if (!parsed) {
      res.status(502).json({ code: 'bad_output', message: `AI 응답을 해석하지 못했습니다(${message.stop_reason}).` });
      return;
    }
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
    if (error instanceof Anthropic.AuthenticationError) {
      res.status(401).json({ code: 'bad_key', message: 'API 키가 올바르지 않습니다. .env 파일의 키를 확인해 주세요.' });
    } else if (error instanceof Anthropic.PermissionDeniedError) {
      res.status(403).json({ code: 'forbidden', message: `이 키로는 ${MODEL} 모델을 쓸 수 없습니다: ${error.message}` });
    } else if (error instanceof Anthropic.RateLimitError) {
      res.status(429).json({ code: 'rate_limit', message: '요청이 많아 잠시 막혔습니다. 조금 뒤에 다시 시도해 주세요.' });
    } else if (error instanceof Anthropic.APIConnectionError) {
      res.status(502).json({ code: 'network', message: 'Claude API에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.' });
    } else if (error instanceof Anthropic.APIError) {
      res.status(502).json({ code: 'api_error', message: `Claude API 오류(${error.status}): ${error.message}` });
    } else {
      console.error(error);
      res.status(500).json({ code: 'server_error', message: '서버에서 문제가 생겼습니다. 터미널의 오류 내용을 확인해 주세요.' });
    }
  }
});

app.listen(PORT, () => {
  console.log(`API 서버: http://localhost:${PORT}  (API 키 ${readApiKey() ? '있음' : '없음 — .env에 넣어 주세요'})`);
});
