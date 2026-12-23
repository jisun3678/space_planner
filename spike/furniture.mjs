// 실험: 가구 사진 → Claude가 도형 부품 목록을 만든다 → three.js로 세운다.
// 사용: node furniture.mjs <사진...> [--dims 가로x깊이x높이] [--effort medium] [--out 이름]
//   --dims 를 주지 않으면 사진 안의 치수 표기를 읽게 한다(없으면 일반적인 크기로 가정).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

const Vec3 = z.object({ x: z.number(), y: z.number(), z: z.number() });
const Furniture = z.object({
  name: z.string(),
  category: z.string(),
  dimensions: z.object({ width: z.number(), depth: z.number(), height: z.number() }),
  dimensionSource: z.enum(['stated_by_user', 'read_from_image', 'estimated']),
  notes: z.string(),
  parts: z.array(z.object({
    name: z.string(),
    shape: z.enum(['box', 'rounded_box', 'cylinder']),
    size: Vec3,
    position: Vec3,
    rotation: Vec3,
    radius: z.number(),
    color: z.string(),
    finish: z.enum(['matte', 'satin', 'glossy', 'wood', 'fabric', 'metal', 'glass']),
  })),
});

const SYSTEM = `You turn pictures of one piece of furniture into a simplified 3D model built from primitive shapes.

The model is used in a home floor-planning app: people place it in a 3D room to check whether it fits and how the room will look. Two things matter most. The overall size must equal the real product's size, because fit and collision are computed from it. And the piece must be recognisable as this particular product — its construction, proportions and colours — from every side, including sides the picture does not show; infer those from how such furniture is normally built.

Input: one or more images of the same piece. They are usually captures from a shopping page, so they may also contain dimension arrows, a size table, or other text. The user may state the dimensions in the message.

Coordinate system, in millimetres: x is left-right, y is up, z is front-back. The floor is y = 0. Centre the piece on x = 0 and z = 0. The front faces +z. The front is the side that faces into the room when the piece stands where it is normally used: a sofa's seat side, a wardrobe's doors, a desk's sitting side, the foot end of a bed. dimensions.width is the extent along x, dimensions.depth along z, dimensions.height along y.

Dimensions: if the user states them, use them. Otherwise read them from the image when it shows them. Shopping pages label sizes in many orders and vocabularies (가로/세로/높이, 폭/깊이/높이, W/D/H), so match each number to an axis by looking at the drawing and its arrows, not by the order of the numbers. If nothing is given, estimate typical dimensions for this kind of product. Report which case applied in dimensionSource.

Each part is one primitive:
- "box": size is the full extent along the part's local x, y, z.
- "rounded_box": like box, with edges rounded by "radius" (cushions, mattresses, soft upholstery).
- "cylinder": its axis is local y; size.y is its length, size.x and size.z are its diameters.
position is the part's centre. rotation is in degrees about x, y, z, applied around the part's own centre; leave it at 0 unless the part is really tilted or a cylinder lies on its side. radius is 0 for anything but rounded_box.

Build the piece the way it is constructed rather than as one solid block: panels with their real thickness, legs, doors and drawer fronts as separate thin slabs, visible seams and reveals as small steps or gaps between parts, handles, cushions, open shelves as real voids between panels. Parts touch or slightly overlap whatever they attach to; nothing floats, and nothing goes below y = 0. Together the parts must span exactly the stated dimensions. Use as many parts as it takes to capture what makes the product recognisable, typically 8 to 40, and skip details smaller than about 10 mm.

color is an sRGB hex string such as "#e8e4dc": the surface's own colour, ignoring shadows and lighting in the picture. finish describes the surface so it can be shaded.

Write name (a short product name), category and notes in Korean. In notes, say in one or two sentences what you simplified or had to guess.`;

// ── 인자 ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const opt = { effort: 'medium' };
const images = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) opt[args[i].slice(2)] = args[++i];
  else images.push(args[i]);
}
if (images.length === 0) {
  console.error('사용: node furniture.mjs <사진...> [--dims 가로x깊이x높이] [--effort medium] [--out 이름]');
  process.exit(1);
}
const outName = opt.out ?? path.basename(images[0]).replace(/\.[^.]+$/, '');
const outDir = path.join(here, 'furniture-out');
fs.mkdirSync(outDir, { recursive: true });

let stated = '';
if (opt.dims) {
  const [w, d, h] = opt.dims.toLowerCase().split('x').map(Number);
  stated = ` Its dimensions are width ${w} mm, depth ${d} mm, height ${h} mm.`;
}
if (opt.note) stated += ` ${opt.note}`; // 좌석 높이처럼 덧붙일 치수

const apiKey = readApiKey();
if (!apiKey) { console.error('.env 에 API 키가 없습니다.'); process.exit(1); }
const client = new Anthropic({ apiKey });

const mediaType = (p) => ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' })[path.extname(p).toLowerCase()] ?? 'image/png';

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
      ...images.map((p) => ({
        type: 'image',
        source: { type: 'base64', media_type: mediaType(p), data: fs.readFileSync(p).toString('base64') },
      })),
      { type: 'text', text: `Build the model of this piece of furniture.${stated}` },
    ],
  }],
  output_config: { effort: opt.effort, format: betaZodOutputFormat(Furniture) },
});
const seconds = (Date.now() - t0) / 1000;

if (message.stop_reason === 'refusal' || !message.parsed_output) {
  console.error('모델을 받지 못했습니다:', message.stop_reason);
  process.exit(1);
}
const model = message.parsed_output;

// ── 부품 전체가 차지하는 범위를 재서 밝힌 치수와 맞는지 본다 ─────────────────
const rad = (deg) => (deg * Math.PI) / 180;
function corners(part) {
  const { x: sx, y: sy, z: sz } = part.size;
  const [rx, ry, rz] = [rad(part.rotation.x), rad(part.rotation.y), rad(part.rotation.z)];
  const out = [];
  for (const dx of [-0.5, 0.5]) for (const dy of [-0.5, 0.5]) for (const dz of [-0.5, 0.5]) {
    let x = dx * sx, y = dy * sy, z = dz * sz;
    // three.js 기본 순서(XYZ)와 같게: Z, Y, X 순으로 돌린다.
    [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
    [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
    [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
    out.push([x + part.position.x, y + part.position.y, z + part.position.z]);
  }
  return out;
}
const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
for (const part of model.parts) for (const c of corners(part)) for (let k = 0; k < 3; k++) {
  min[k] = Math.min(min[k], c[k]); max[k] = Math.max(max[k], c[k]);
}
const bbox = { min, max, size: max.map((v, k) => v - min[k]) };

const usage = { input: message.usage.input_tokens, output: message.usage.output_tokens };
const cost = (usage.input * PRICE.input + usage.output * PRICE.output) / 1e6;
const result = { source: images.map((p) => path.basename(p)), model: message.model, effort: opt.effort, seconds, usage, costUsd: cost, bbox, furniture: model };
fs.writeFileSync(path.join(outDir, `${outName}.json`), JSON.stringify(result, null, 2));

const photo = `data:${mediaType(images[0])};base64,${fs.readFileSync(images[0]).toString('base64')}`;
const html = fs.readFileSync(path.join(here, 'furniture.template.html'), 'utf8')
  .replace('/*__DATA__*/null', JSON.stringify(result))
  .replace('__PHOTO__', photo);
fs.writeFileSync(path.join(outDir, `${outName}.html`), html);

const d = model.dimensions;
console.log(`이름: ${model.name} (${model.category})`);
console.log(`치수: 가로 ${d.width} × 깊이 ${d.depth} × 높이 ${d.height} mm — 출처 ${model.dimensionSource}`);
console.log(`부품 범위: ${bbox.size.map((v) => Math.round(v)).join(' × ')} mm (x × y(높이) × z), 바닥 y=${Math.round(min[1])}`);
console.log(`부품 수: ${model.parts.length}`);
console.log(`메모: ${model.notes}`);
console.log(`응답 모델: ${message.model} · 노력 ${opt.effort} · ${seconds.toFixed(1)}초 · 입력 ${usage.input} / 출력 ${usage.output} 토큰 · 약 $${cost.toFixed(3)}`);
console.log(`결과: ${path.join(outDir, `${outName}.html`)}`);
