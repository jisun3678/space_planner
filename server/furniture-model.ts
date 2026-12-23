// 가구 사진 → 도형 부품으로 조립한 3D 모델. Claude가 사진을 보고 부품 목록을 만든다.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import type { Dims, DimensionSource, Part } from '../src/furniture/types';
import { DIM_MAX, DIM_MIN } from '../src/furniture/types';
import { AppError, MODEL } from './env';

const Vec3 = z.object({ x: z.number(), y: z.number(), z: z.number() });
const Draft = z.object({
  name: z.string(),
  category: z.string(),
  dimensions: z.object({ width: z.number(), depth: z.number(), height: z.number() }),
  dimensionSource: z.enum(['stated_by_user', 'read_from_image', 'estimated']),
  notes: z.string(),
  parts: z.array(z.object({
    name: z.string(),
    shape: z.enum(['box', 'rounded_box', 'cylinder', 'soft']),
    size: Vec3,
    position: Vec3,
    rotation: Vec3,
    radius: z.number(),
    sag: z.number(),
    color: z.string(),
    finish: z.enum(['matte', 'satin', 'glossy', 'wood', 'fabric', 'metal', 'glass']),
  })),
});
type Draft = z.infer<typeof Draft>;

const SYSTEM = `You turn pictures of one piece of furniture into a simplified 3D model built from primitive shapes.

The model is used in a home floor-planning app: people place it in a 3D room to check whether it fits and how the room will look. Two things matter most. The overall size must equal the real product's size, because fit and collision are computed from it. And the piece must be recognisable as this particular product — its construction, proportions and colours — from every side, including sides the picture does not show; infer those from how such furniture is normally built.

Input: one or more images of the same piece. They are usually captures from a shopping page, so they may also contain dimension arrows, a size table, or other text. The user may state the dimensions in the message.

Coordinate system, in millimetres: x is left-right, y is up, z is front-back. The floor is y = 0. Centre the piece on x = 0 and z = 0. The front faces +z. The front is the side that faces into the room when the piece stands where it is normally used: a sofa's seat side, a wardrobe's doors, a desk's sitting side, the foot end of a bed. dimensions.width is the extent along x, dimensions.depth along z, dimensions.height along y.

Dimensions: if the user states them, use them. Otherwise read them from the image when it shows them. Shopping pages label sizes in many orders and vocabularies (가로/세로/높이, 폭/깊이/높이, W/D/H), so match each number to an axis by looking at the drawing and its arrows, not by the order of the numbers. If nothing is given, estimate typical dimensions for this kind of product. Report which case applied in dimensionSource.

Position in use: some pieces can be set up in more than one way (a beanbag stood upright, laid flat, or laid on its long side against a wall as a backrest; a folding chair). If the user says how the piece will be positioned, model it in that position even when the picture shows another one, and read the stated dimensions as the extents in that position.

Each part is one primitive:
- "box": size is the full extent along the part's local x, y, z.
- "rounded_box": like box, with edges rounded by "radius" (cushions, mattresses, soft upholstery).
- "cylinder": its axis is local y; size.y is its length, size.x and size.z are its diameters.
- "soft": a body with no frame, filled with beads, foam crumb or fibre and held in shape only by its cover — a beanbag, floor cushion, pouf, bolster, loose pillow. size is its full extent along local x, y, z. It is drawn as one bulging form without flat faces or edges: round in cross-section and, when one axis is clearly the longest, sausage-like along that axis with rounded ends. "sag" (0 to 1) says how far it has settled under its own weight toward local -y: 0 is plump and symmetrical, as on a product page; 1 is slumped, flattened underneath and wider at the bottom than at the top. Keep local -y pointing down for a part with sag. Each soft part is drawn as its own bulge, with a visible crease where two of them meet, so a one-piece bag is normally a single soft part: with sag it already gets an uneven top, slightly hollow in the middle and fuller toward one end (+x along a long bag). Add a second part only for a clearly separate lobe or fold, such as a bag bent into an L or a section folded up against a wall. Upholstery fixed to a frame (sofa cushions, mattresses) stays "rounded_box".
position is the part's centre. rotation is in degrees about x, y, z, applied around the part's own centre; leave it at 0 unless the part is really tilted or a cylinder lies on its side. radius is 0 for anything but rounded_box, and sag is 0 for anything but soft.

Build the piece the way it is constructed rather than as one solid block: panels with their real thickness, legs, doors and drawer fronts as separate thin slabs, visible seams and reveals as small steps or gaps between parts, handles, cushions, open shelves as real voids between panels. Every part is attached to something: it touches or slightly overlaps the parts it is fixed to, so check each rail, brace and bar against the positions of the legs or panels it spans between. Nothing floats, and nothing goes below y = 0. Together the parts must span exactly the stated dimensions. Use as many parts as it takes to capture what makes the product recognisable, typically 8 to 40 (a one-piece soft item such as a beanbag needs only a few), and skip details smaller than about 10 mm. A wall-mounted piece (wall air conditioner, wall shelf) is modelled with its lowest point at y = 0 and the side fixed to the wall at the back (-z); the app hangs it at the right height.

color is an sRGB hex string such as "#e8e4dc": the surface's own colour, ignoring shadows and lighting in the picture. finish says how the surface looks so it can be shaded, not what the part is made of. "metal" is rendered as a mirror-like surface that picks up its surroundings, so keep it for bare, reflective metal such as chrome, stainless steel, polished aluminium or brass. Painted or powder-coated metal (white steel shelving, black steel legs) looks like its coating: give it the coating's colour with "satin" or "matte".

Write name (a short product name), category and notes in Korean. In notes, say in one or two sentences what you simplified or had to guess. The notes are read by the person who owns the furniture, so use everyday words and leave out axis names, field names and shape names from this prompt.`;

const rad = (deg: number) => (deg * Math.PI) / 180;

/** 부품이 차지하는 범위(축에 맞춘 상자). 회전은 three.js 기본 순서(XYZ)와 같게 계산한다. */
function bounds(part: Part): { min: number[]; max: number[] } {
  const [rx, ry, rz] = [rad(part.rotation.x), rad(part.rotation.y), rad(part.rotation.z)];
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const dx of [-0.5, 0.5]) for (const dy of [-0.5, 0.5]) for (const dz of [-0.5, 0.5]) {
    let x = dx * part.size.x, y = dy * part.size.y, z = dz * part.size.z;
    [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
    [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
    [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
    const c = [x + part.position.x, y + part.position.y, z + part.position.z];
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], c[k]); max[k] = Math.max(max[k], c[k]); }
  }
  return { min, max };
}

const TOUCH_MM = 4;

/** 다른 어떤 부품과도 닿지 않는 부품을 찾는다. 범위 상자로 보므로 실제보다 너그럽다(놓치는 쪽으로 틀린다). */
export function floatingParts(parts: Part[]): Part[] {
  if (parts.length < 2) return [];
  const boxes = parts.map(bounds);
  return parts.filter((_, i) => !boxes.some((b, j) => j !== i && [0, 1, 2].every(
    (k) => boxes[i].min[k] - TOUCH_MM <= b.max[k] && boxes[i].max[k] + TOUCH_MM >= b.min[k],
  )));
}

const finite = (v: { x: number; y: number; z: number }) => [v.x, v.y, v.z].every(Number.isFinite);

function cleanParts(draft: Draft): Part[] {
  return draft.parts
    .filter((p) => finite(p.size) && finite(p.position) && finite(p.rotation) && p.size.x > 0 && p.size.y > 0 && p.size.z > 0)
    .slice(0, 120)
    .map((p) => ({
      ...p,
      radius: Number.isFinite(p.radius) && p.radius > 0 ? p.radius : 0,
      sag: p.shape === 'soft' && Number.isFinite(p.sag) ? Math.min(1, Math.max(0, p.sag)) : 0,
      color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '#cccccc',
    }));
}

interface Reply { draft: Draft; tokens: number; aiModel: string }

async function ask(client: Anthropic, photoPng: Buffer, text: string): Promise<Reply> {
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
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: photoPng.toString('base64') } },
        { type: 'text', text },
      ],
    }],
    output_config: { effort: 'medium', format: betaZodOutputFormat(Draft) },
  });
  if (message.stop_reason === 'refusal') throw new AppError(422, 'refusal', 'AI가 이 사진으로 모델 만들기를 거절했습니다.');
  if (!message.parsed_output) throw new AppError(502, 'bad_output', `AI 응답을 해석하지 못했습니다(${message.stop_reason}).`);
  return {
    draft: message.parsed_output,
    tokens: message.usage.input_tokens + message.usage.output_tokens,
    aiModel: message.model,
  };
}

export interface Generated {
  name: string;
  category: string;
  notes: string;
  parts: Part[];
  dims: Dims;
  dimensionSource: DimensionSource;
  tokens: number;
  aiModel: string;
  repaired: boolean;
}

/** 사진 한 장으로 모델을 만든다. dims를 주면 그 크기로, 안 주면 사진에서 읽거나 추정한다. */
export async function generateModel(client: Anthropic, photoPng: Buffer, dims: Dims | null, note: string): Promise<Generated> {
  let request = 'Build the model of this piece of furniture.';
  if (dims) request += ` Its dimensions are width ${dims.width} mm, depth ${dims.depth} mm, height ${dims.height} mm.`;
  if (note) request += ` Additional information from the user: ${note}`;

  let reply = await ask(client, photoPng, request);
  let parts = cleanParts(reply.draft);
  let tokens = reply.tokens;
  let repaired = false;

  // 어디에도 닿지 않는 부품이 있으면 한 번만 고쳐 달라고 한다.
  const loose = floatingParts(parts);
  if (loose.length > 0) {
    const fix = `${request}

Here is a first draft of the model:
${JSON.stringify(reply.draft)}

An automatic check found parts that do not touch any other part: ${loose.map((p) => `"${p.name}"`).join(', ')}. In the real piece each of them is fixed to something. Look at the picture again to see what each one spans between, then move or resize it so that it meets those parts (or drop it if it should not exist). Return the complete corrected model, leaving everything else as it is.`;
    const second = await ask(client, photoPng, fix);
    const fixedParts = cleanParts(second.draft);
    tokens += second.tokens;
    if (fixedParts.length > 0 && floatingParts(fixedParts).length < loose.length) {
      reply = second;
      parts = fixedParts;
      repaired = true;
    }
  }
  if (parts.length === 0) throw new AppError(502, 'empty_model', 'AI가 부품을 하나도 만들지 못했습니다. 다시 시도해 주세요.');

  const d = reply.draft.dimensions;
  const usable = [d.width, d.depth, d.height].every((v) => Number.isFinite(v) && v >= DIM_MIN && v <= DIM_MAX);
  let outDims = dims;
  if (!outDims && usable) outDims = { width: Math.round(d.width), depth: Math.round(d.depth), height: Math.round(d.height) };
  if (!outDims) {
    // 치수가 이상하면 부품 전체 범위를 치수로 삼는다.
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const b of parts.map(bounds)) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
    const clamp = (v: number) => Math.min(DIM_MAX, Math.max(DIM_MIN, Math.round(v)));
    outDims = { width: clamp(max[0] - min[0]), depth: clamp(max[2] - min[2]), height: clamp(max[1] - min[1]) };
  }

  return {
    name: reply.draft.name.trim().slice(0, 60),
    category: reply.draft.category.trim().slice(0, 40),
    notes: reply.draft.notes.trim(),
    parts,
    dims: outDims,
    dimensionSource: dims ? 'stated_by_user' : usable ? reply.draft.dimensionSource : 'estimated',
    tokens,
    aiModel: reply.aiModel,
    repaired,
  };
}
