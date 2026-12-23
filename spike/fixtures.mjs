// 실험: 평면도에 그려진 붙박이(싱크대·붙박이장·욕실 기구 등)를 Claude가 찾아 상자로 돌려준다.
// 받은 상자의 변을 그림의 실제 경계선에 맞춰 다듬고, 얼마나 움직였는지로 위치 정확도를 본다.
// 사용: node fixtures.mjs <평면도.png> [--effort medium] [--out 이름]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
// 실험 폴더에는 다른 패키지가 끌고 온 옛 zod가 있어서, 프로그램이 쓰는 zod를 경로로 직접 가져온다.
import { z } from '../node_modules/zod/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODEL = 'claude-opus-5-5';
const PRICE = { input: 4, output: 20 }; // 달러 / 100만 토큰

function readApiKey() {
  const text = fs.readFileSync(path.join(here, '..', '.env'), 'utf8');
  const m = text.match(/^\s*ANTHROPIC_API_KEY\s*=\s*(.*)$/m);
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
}

const KINDS = [
  'kitchen_counter', 'sink', 'cooktop', 'refrigerator', 'built_in_closet', 'shoe_cabinet', 'storage_cabinet',
  'bathtub', 'shower', 'toilet', 'washbasin', 'washing_machine', 'boiler_or_ac_unit', 'shaft', 'other',
];
const Fixtures = z.object({
  items: z.array(z.object({
    name: z.string(),
    kind: z.enum(KINDS),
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
- blocksFloor: true when furniture cannot stand there. False only for things drawn on the floor that take up no floor space.
- sure: false when you are guessing what the drawn shape is.

Plans come in many drawing styles: rendered with textures, flat colours, or line drawings with dimensions. Rely on what is drawn rather than on where such fixtures usually are.`;

// ── 인자 ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const opt = { effort: 'medium' };
let image = '';
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) opt[args[i].slice(2)] = args[++i];
  else image = args[i];
}
if (!image) { console.error('사용: node fixtures.mjs <평면도.png> [--effort medium] [--out 이름]'); process.exit(1); }
const outName = opt.out ?? `fixtures-${path.basename(image).replace(/\.[^.]+$/, '')}`;
const outDir = path.join(here, 'fixtures-out');
fs.mkdirSync(outDir, { recursive: true });

const bytes = fs.readFileSync(image);
const png = PNG.sync.read(bytes);
const { width: W, height: H } = png;

const apiKey = readApiKey();
if (!apiKey) { console.error('.env 에 API 키가 없습니다.'); process.exit(1); }
const client = new Anthropic({ apiKey });
const t0 = Date.now();
const message = await client.beta.messages.parse({
  model: MODEL,
  max_tokens: 16000,
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default',
  system: SYSTEM,
  messages: [{
    role: 'user',
    content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: bytes.toString('base64') } },
      { type: 'text', text: `The image is ${W} pixels wide and ${H} pixels high. List the built-in fixtures.` },
    ],
  }],
  output_config: { effort: opt.effort, format: betaZodOutputFormat(Fixtures) },
});
const seconds = (Date.now() - t0) / 1000;
if (message.stop_reason === 'refusal' || !message.parsed_output) {
  console.error('결과를 받지 못했습니다:', message.stop_reason);
  process.exit(1);
}

// ── 상자의 변을 그림의 실제 경계선에 맞춘다 ──────────────────────────────────
// 변을 그림의 경계선에 맞춰 옮겨 보는 범위(픽셀). 실험해 보니 AI가 준 상자가 이미 정확하고,
// 옮기면 벽이나 치수선 같은 더 강한 경계로 잘못 붙는 경우가 있어서 기본은 0(옮기지 않음)으로 둔다.
const REACH = Number(opt.refine ?? 0);
const at = (x, y) => {
  const i = (Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))) * 4;
  return [png.data[i], png.data[i + 1], png.data[i + 2]];
};
const diff = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
/** x 위치의 세로선을 사이에 두고 좌우 색이 얼마나 다른지(y0..y1 평균) */
const edgeV = (x, y0, y1) => { let s = 0, n = 0; for (let y = y0; y <= y1; y += 2) { s += diff(at(x - 2, y), at(x + 1, y)); n++; } return n ? s / n : 0; };
const edgeH = (y, x0, x1) => { let s = 0, n = 0; for (let x = x0; x <= x1; x += 2) { s += diff(at(x, y - 2), at(x, y + 1)); n++; } return n ? s / n : 0; };
function best(score, from) {
  let bestAt = from, bestScore = score(from) * 1.15 + 6; // 뚜렷이 더 강한 경계가 있을 때만 옮긴다.
  for (let d = -REACH; d <= REACH; d++) {
    const s = score(from + d) - Math.abs(d) * 0.4; // 가까운 경계를 조금 더 쳐준다.
    if (s > bestScore) { bestScore = s; bestAt = from + d; }
  }
  return bestAt;
}
function refine(b) {
  let x0 = Math.round(b.x), y0 = Math.round(b.y), x1 = Math.round(b.x + b.w), y1 = Math.round(b.y + b.h);
  const insetY = Math.round((y1 - y0) * 0.15), insetX = Math.round((x1 - x0) * 0.15);
  const nx0 = best((x) => edgeV(x, y0 + insetY, y1 - insetY), x0);
  const nx1 = best((x) => edgeV(x, y0 + insetY, y1 - insetY), x1);
  const ny0 = best((y) => edgeH(y, x0 + insetX, x1 - insetX), y0);
  const ny1 = best((y) => edgeH(y, x0 + insetX, x1 - insetX), y1);
  if (nx1 - nx0 < 4 || ny1 - ny0 < 4) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, shift: [0, 0, 0, 0] };
  return { x: nx0, y: ny0, w: nx1 - nx0, h: ny1 - ny0, shift: [nx0 - x0, ny0 - y0, nx1 - x1, ny1 - y1] };
}

const items = message.parsed_output.items
  .filter((it) => [it.x, it.y, it.w, it.h].every(Number.isFinite) && it.w > 2 && it.h > 2)
  .map((it, index) => ({ index, ...it, refined: refine(it) }));

const usage = { input: message.usage.input_tokens, output: message.usage.output_tokens };
const cost = (usage.input * PRICE.input + usage.output * PRICE.output) / 1e6;
const result = { source: path.basename(image), width: W, height: H, model: message.model, effort: opt.effort, seconds, usage, costUsd: cost, items };
fs.writeFileSync(path.join(outDir, `${outName}.json`), JSON.stringify(result, null, 2));
const html = fs.readFileSync(path.join(here, 'fixtures.template.html'), 'utf8')
  .replace('/*__DATA__*/null', JSON.stringify(result))
  .replace('__IMAGE__', `data:image/png;base64,${bytes.toString('base64')}`);
fs.writeFileSync(path.join(outDir, `${outName}.html`), html);

const shifts = items.flatMap((it) => it.refined.shift.map(Math.abs));
const moved = shifts.filter((s) => s > 0);
console.log(`${path.basename(image)} (${W}×${H}) — 붙박이 ${items.length}개`);
for (const it of items) {
  console.log(`  #${String(it.index).padStart(2)} ${it.name.padEnd(8)} ${it.kind.padEnd(18)} 높이 ${String(Math.round(it.heightMm)).padStart(4)}mm ${it.blocksFloor ? '장애물' : '      '} ${it.sure ? '' : '(추측) '}상자 ${Math.round(it.x)},${Math.round(it.y)} ${Math.round(it.w)}×${Math.round(it.h)} · 다듬기 ${it.refined.shift.join(',')}`);
}
console.log(`변 ${shifts.length}개 중 ${moved.length}개가 경계선으로 옮겨짐, 옮긴 거리 중앙값 ${moved.sort((a, b) => a - b)[Math.floor(moved.length / 2)] ?? 0}px, 최대 ${Math.max(0, ...shifts)}px`);
console.log(`응답 모델: ${message.model} · 노력 ${opt.effort} · ${seconds.toFixed(1)}초 · 입력 ${usage.input} / 출력 ${usage.output} 토큰 · 약 $${cost.toFixed(3)}`);
console.log(`결과: ${path.join(outDir, `${outName}.html`)}`);
