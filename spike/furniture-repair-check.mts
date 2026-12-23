// 떠 있는 부품 검사와 "한 번 고치기"를 확인한다.
// 첫 응답은 예전 실험에서 보강대가 떠 있던 의자 초안으로 바꿔치기하고, 고치는 호출만 실제 API로 보낸다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { floatingParts, generateModel } from '../server/furniture-model';
import { readApiKey } from '../server/env';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'furniture-out');
for (const name of ['chair', 'desk', 'shelf', 'frame-medium']) {
  const parts = JSON.parse(fs.readFileSync(`${out}/${name}.json`, 'utf8')).furniture.parts;
  console.log(`검사 ${name}: 떠 있는 부품 →`, floatingParts(parts).map((p: { name: string }) => p.name));
}

const draft = JSON.parse(fs.readFileSync(`${out}/chair.json`, 'utf8')).furniture;
const real = new Anthropic({ apiKey: readApiKey() });
let calls = 0;
const fake = { beta: { messages: { parse: async (params: any) => {
  calls++;
  if (calls === 1) return { stop_reason: 'end_turn', parsed_output: draft, usage: { input_tokens: 0, output_tokens: 0 }, model: 'stub' };
  return real.beta.messages.parse(params);
} } } } as unknown as Anthropic;

const photo = fs.readFileSync(path.join(here, '..', 'samples', 'furniture', 'chair_483X526X463_862.png'));
const made = await generateModel(fake, photo, { width: 483, depth: 526, height: 862 }, '좌석 높이 463mm');
console.log('API 호출 수(바꿔치기 포함):', calls, '| 고쳐졌나:', made.repaired, '| 토큰:', made.tokens);
console.log('고친 뒤 떠 있는 부품:', floatingParts(made.parts).map((p) => p.name));
for (const p of made.parts.filter((p) => p.name.includes('보강'))) console.log(' ', p.name, 'size', Object.values(p.size).join('x'), 'pos', Object.values(p.position).join(','), 'rot', Object.values(p.rotation).join(','));
