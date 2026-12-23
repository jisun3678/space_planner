// 작업 저장. 평면도 한 장과 그 상태(판별 결과·방 크기·가구 배치)가 작업 하나이고, data/projects/<id>/ 에 둔다.
// 여러 작업을 저장해 두고 골라서 열 수 있다. 앱을 열 때 처음 뜨는 작업(기본)은 current.json 이 가리킨다.
import express from 'express';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectInfo, ProjectState } from '../src/placement/types';
import { AppError, ROOT, sendError } from './env';

const BASE = path.join(ROOT, 'data', 'projects');
const LEGACY = path.join(ROOT, 'data', 'project'); // 작업을 하나만 저장하던 때의 자리
const CURRENT = path.join(BASE, 'current.json');
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const dirOf = (id: string) => path.join(BASE, id);
const stateOf = (id: string) => path.join(dirOf(id), 'state.json');
const planOf = (id: string) => path.join(dirOf(id), 'plan.png');
const exists = (id: string) => ID.test(id) && fs.existsSync(stateOf(id)) && fs.existsSync(planOf(id));

function writeJson(file: string, value: unknown) {
  // 쓰는 도중 꺼져도 이전 내용이 깨지지 않게, 옆에 쓰고 바꿔치기한다.
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

/** 저장 폴더를 준비한다. 예전 방식으로 저장된 작업이 있으면 그대로 옮겨 온다. */
function ready() {
  if (fs.existsSync(BASE)) return;
  fs.mkdirSync(BASE, { recursive: true });
  if (fs.existsSync(path.join(LEGACY, 'state.json')) && fs.existsSync(path.join(LEGACY, 'plan.png'))) {
    const id = randomUUID();
    fs.renameSync(LEGACY, dirOf(id));
    writeJson(CURRENT, { id });
  }
}

/** 저장된 작업 목록. 최근에 저장한 것이 먼저. */
function list(): ProjectInfo[] {
  ready();
  const out: ProjectInfo[] = [];
  for (const id of fs.readdirSync(BASE)) {
    if (!exists(id)) continue;
    try {
      const state = JSON.parse(fs.readFileSync(stateOf(id), 'utf8')) as ProjectState;
      out.push({ id, name: state.name, placements: state.placements?.length ?? 0, savedAt: fs.statSync(stateOf(id)).mtime.toISOString() });
    } catch { /* 읽지 못하는 작업은 목록에서 뺀다 */ }
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** 앱을 열 때 처음 뜨는 작업. 지정된 것이 없거나 지워졌으면 가장 최근 작업. */
function current(projects: ProjectInfo[]): string | null {
  try {
    const id = (JSON.parse(fs.readFileSync(CURRENT, 'utf8')) as { id?: string }).id;
    if (id && projects.some((p) => p.id === id)) return id;
  } catch { /* 지정된 것이 없다 */ }
  return projects[0]?.id ?? null;
}

function need(id: string): string {
  ready();
  if (!exists(id)) throw new AppError(404, 'not_found', '저장된 작업을 찾지 못했습니다.');
  return id;
}

export const project = express.Router();

project.get('/', (_req, res) => {
  try {
    const projects = list();
    res.json({ current: current(projects), projects });
  } catch (error) {
    sendError(res, error);
  }
});

// 앱을 열 때 처음 뜰 작업을 정한다.
project.put('/current', (req, res) => {
  try {
    writeJson(CURRENT, { id: need(String((req.body as { id?: unknown }).id ?? '')) });
    res.json({ ok: true });
  } catch (error) {
    sendError(res, error);
  }
});

project.get('/:id', (req, res) => {
  try {
    res.json(JSON.parse(fs.readFileSync(stateOf(need(req.params.id)), 'utf8')) as ProjectState);
  } catch (error) {
    sendError(res, error);
  }
});

project.get('/:id/plan.png', (req, res) => {
  try {
    const file = planOf(need(req.params.id));
    res.set('Cache-Control', 'no-store');
    res.sendFile(file);
  } catch (error) {
    sendError(res, error);
  }
});

// 상태를 저장한다. plan(PNG, base64)은 새 작업을 처음 저장할 때 함께 보낸다. 그때 이 작업이 기본이 된다.
project.put('/:id', (req, res) => {
  try {
    ready();
    const id = req.params.id;
    if (!ID.test(id)) throw new AppError(400, 'bad_request', '작업 번호가 올바르지 않습니다.');
    const { state, plan } = req.body as { state?: ProjectState; plan?: unknown };
    if (!state || state.version !== 1 || !Array.isArray(state.placements)) throw new AppError(400, 'bad_request', '저장할 내용이 올바르지 않습니다.');
    if (plan !== undefined) {
      const png = typeof plan === 'string' ? Buffer.from(plan, 'base64') : Buffer.alloc(0);
      if (!png.subarray(0, 4).equals(PNG_MAGIC)) throw new AppError(400, 'bad_request', '평면도 이미지 형식이 올바르지 않습니다.');
      fs.mkdirSync(dirOf(id), { recursive: true });
      fs.writeFileSync(planOf(id), png);
    } else if (!fs.existsSync(planOf(id))) {
      throw new AppError(409, 'no_plan', '저장된 평면도가 없어 상태만 저장할 수 없습니다.');
    }
    writeJson(stateOf(id), state);
    if (plan !== undefined) writeJson(CURRENT, { id });
    res.json({ ok: true });
  } catch (error) {
    sendError(res, error);
  }
});

project.delete('/:id', (req, res) => {
  try {
    fs.rmSync(dirOf(need(req.params.id)), { recursive: true });
    res.json({ ok: true });
  } catch (error) {
    sendError(res, error);
  }
});
