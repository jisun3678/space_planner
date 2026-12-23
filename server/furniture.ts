// 가구 목록 API. 가구 한 점은 data/furniture/<id>/ 폴더에 사진·누끼·정보(meta.json)로 저장한다.
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import type { Dims, Furniture } from '../src/furniture/types';
import { DEFAULT_NAME, DIM_MAX, DIM_MIN } from '../src/furniture/types';
import { AppError, ROOT, readApiKey, sendError } from './env';
import { makeCutout } from './cutout';
import { generateModel } from './furniture-model';

const DIR = path.join(ROOT, 'data', 'furniture');
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const folder = (id: string) => {
  if (!ID.test(id)) throw new AppError(404, 'not_found', '그 가구를 찾지 못했습니다.');
  return path.join(DIR, id);
};

function load(id: string): Furniture {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder(id), 'meta.json'), 'utf8')) as Furniture;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(404, 'not_found', '그 가구를 찾지 못했습니다.');
  }
}

function save(item: Furniture): Furniture {
  fs.writeFileSync(path.join(folder(item.id), 'meta.json'), JSON.stringify(item, null, 2));
  return item;
}

/** 치수 입력을 확인한다. null은 "아직 모름". */
function readDims(value: unknown): Dims | null {
  if (value === null || value === undefined) return null;
  const v = value as Record<string, unknown>;
  const nums = [v.width, v.depth, v.height];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= DIM_MIN && n <= DIM_MAX)) {
    throw new AppError(400, 'bad_dims', `크기는 가로·깊이·높이 모두 ${DIM_MIN}에서 ${DIM_MAX} 사이의 숫자(mm)여야 합니다.`);
  }
  const [width, depth, height] = (nums as number[]).map(Math.round);
  return { width, depth, height };
}

const readNote = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 200) : '');

export const furniture = express.Router();

furniture.get('/', (_req, res) => {
  try {
    const ids = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((name) => ID.test(name)) : [];
    const items: Furniture[] = [];
    for (const id of ids) {
      try { items.push(load(id)); } catch { /* 정보 파일이 없는 폴더는 건너뛴다 */ }
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json(items);
  } catch (error) {
    sendError(res, error);
  }
});

// 사진을 받아 누끼를 따고 새 가구로 저장한다.
furniture.post('/', async (req, res) => {
  try {
    const { photo } = req.body as { photo?: unknown };
    if (typeof photo !== 'string' || photo.length === 0) throw new AppError(400, 'bad_request', '사진이 없습니다.');
    const png = Buffer.from(photo, 'base64');
    if (!png.subarray(0, 4).equals(PNG_MAGIC)) throw new AppError(400, 'bad_request', '사진 형식이 올바르지 않습니다.');

    const cut = await makeCutout(png);
    const id = crypto.randomUUID();
    fs.mkdirSync(folder(id), { recursive: true });
    fs.writeFileSync(path.join(folder(id), 'photo.png'), png);
    fs.writeFileSync(path.join(folder(id), 'cutout.png'), cut.png);
    res.json(save({
      id,
      name: DEFAULT_NAME,
      createdAt: new Date().toISOString(),
      dims: null,
      dimensionSource: null,
      note: '',
      display: 'cutout',
      cutout: { width: cut.width, height: cut.height },
      model: null,
    }));
  } catch (error) {
    sendError(res, error);
  }
});

// 3D 모델을 만든다(또는 다시 만든다). 치수를 주면 그 크기로, 안 주면 사진에서 읽거나 추정한다.
furniture.post('/:id/generate', async (req, res) => {
  try {
    const item = load(req.params.id);
    const body = req.body as { dims?: unknown; note?: unknown };
    const dims = readDims(body.dims);
    const note = readNote(body.note);
    const apiKey = readApiKey();
    if (!apiKey) throw new AppError(401, 'no_key', '.env 파일에 API 키가 없습니다.');

    const photo = fs.readFileSync(path.join(folder(item.id), 'photo.png'));
    const made = await generateModel(new Anthropic({ apiKey }), photo, dims, note);

    // 만드는 동안 이름 등이 바뀌었을 수 있으므로 다시 읽어서 덮어쓴다.
    const latest = load(item.id);
    res.json(save({
      ...latest,
      name: latest.name === DEFAULT_NAME && made.name ? made.name : latest.name,
      dims: made.dims,
      dimensionSource: made.dimensionSource,
      note,
      display: 'model',
      model: {
        category: made.category,
        notes: made.notes,
        parts: made.parts,
        generatedAt: new Date().toISOString(),
        aiModel: made.aiModel,
        tokens: made.tokens,
        repaired: made.repaired,
      },
    }));
  } catch (error) {
    sendError(res, error);
  }
});

furniture.patch('/:id', (req, res) => {
  try {
    const item = load(req.params.id);
    const body = req.body as Record<string, unknown>;
    if ('name' in body) {
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
      if (!name) throw new AppError(400, 'bad_name', '이름을 넣어 주세요.');
      item.name = name;
    }
    if ('dims' in body) {
      const dims = readDims(body.dims);
      if (!dims && item.model) throw new AppError(400, 'bad_dims', '3D 모델이 있는 가구는 크기를 비울 수 없습니다.');
      if (dims && JSON.stringify(dims) !== JSON.stringify(item.dims)) item.dimensionSource = 'stated_by_user';
      if (!dims) item.dimensionSource = null;
      item.dims = dims;
    }
    if ('note' in body) item.note = readNote(body.note);
    if ('display' in body) {
      if (body.display !== 'model' && body.display !== 'cutout') throw new AppError(400, 'bad_request', '표시 방식이 올바르지 않습니다.');
      item.display = body.display === 'model' && !item.model ? 'cutout' : body.display;
    }
    res.json(save(item));
  } catch (error) {
    sendError(res, error);
  }
});

furniture.delete('/:id', (req, res) => {
  try {
    const item = load(req.params.id); // 있는 가구인지 먼저 확인
    fs.rmSync(folder(item.id), { recursive: true });
    res.json({ ok: true });
  } catch (error) {
    sendError(res, error);
  }
});

furniture.get('/:id/:file', (req, res) => {
  try {
    const { id, file } = req.params;
    if (file !== 'photo.png' && file !== 'cutout.png') throw new AppError(404, 'not_found', '그 파일을 찾지 못했습니다.');
    const full = path.join(folder(id), file);
    if (!fs.existsSync(full)) throw new AppError(404, 'not_found', '그 파일을 찾지 못했습니다.');
    res.sendFile(full);
  } catch (error) {
    sendError(res, error);
  }
});
