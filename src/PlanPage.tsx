import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analyze, type Analysis, type Candidate, type OpeningType, type Rect } from './recognize/core.js';
import { buildSheets } from './recognize/sheet';
import { ApiError, classify, hasApiKey } from './api';
import { Plan2D } from './view/Plan2D';
import { Scene3D, type PlacedView } from './view/Scene3D';
import { cutoutUrl } from './furniture/api';
import type { Furniture } from './furniture/types';
import { detectFixtures } from './fixtures/detect';
import type { Fixture } from './fixtures/types';
import { roomFinishes, type Finish } from './view/floors';
import {
  clearances, corners, DOOR_CLEAR_MM, findIssues, firstStand, footprint, HEAD_CLEAR_MM, insideFootprint, LIFT_MAX_MM, moveForGap, normalizeAngle, rectObstacle, restHeight, severity, snapAngle, snapCentre,
  STAND_MARGIN_MM, standClear, WALK_STEP_MM, walkFrom,
  type Eye, type Guide, type Issue, type Obstacle, type Placed,
} from './placement/geometry';
import { deleteProject, listProjects, loadProject, planUrl, saveProject, setCurrentProject } from './placement/api';
import type { Placement, ProjectInfo, ProjectState } from './placement/types';

/** 이보다 큰 캡처는 줄여서 읽는다(인식 시간과 메모리를 위해). */
const MAX_EDGE = 3000;

interface Source {
  name: string;
  url: string;
  canvas: HTMLCanvasElement;
  analysis: Analysis;
}

type Judge =
  | { kind: 'running' }
  | { kind: 'ai'; model: string; tokens: number }
  | { kind: 'rule'; reason: string };

/** 붙박이 찾기의 진행 상태 */
type FixtureJudge =
  | { kind: 'running' }
  | { kind: 'ai'; model: string; tokens: number }
  | { kind: 'none'; reason: string };

type Labels = Record<number, OpeningType>;

const CYCLE: Record<OpeningType, OpeningType> = { door: 'window', window: 'passage', passage: 'door', none: 'door' };
const SIDE_LABEL = { front: '앞', back: '뒤', left: '왼쪽', right: '오른쪽' } as const;
/** 키보드로 걸을 때 벽에서 떨어지는 거리(mm). 문을 지나기 쉽도록 눌러서 설 때보다 조금 좁게 잡는다. */
const WALK_MARGIN_MM = 180;
const NO_FINISHES = new Map<number, Finish>();
const fmt = (n: number) => Math.round(n).toLocaleString('ko-KR');

interface Props {
  active: boolean;
  /** 등록된 가구. 아직 불러오는 중이거나 불러오지 못했으면 null. */
  furniture: Furniture[] | null;
}

/** 평면도 화면: 캡처 → 벽·문·창·붙박이 인식 → 3D 방 → 가구 배치. 작업 내용은 자동으로 저장된다. */
export function PlanPage({ active, furniture }: Props) {
  const [source, setSource] = useState<Source | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [judge, setJudge] = useState<Judge | null>(null);
  const [aiLabels, setAiLabels] = useState<Labels>({});
  const [edits, setEdits] = useState<Labels>({});
  const [fixtures, setFixtures] = useState<Fixture[] | null>(null); // null = 아직 찾지 않음
  const [fixtureJudge, setFixtureJudge] = useState<FixtureJudge | null>(null);
  const [picked, setPicked] = useState<{ x: number; y: number } | null>(null);
  const [mmPerPx, setMmPerPx] = useState<number | null>(null);
  const [axis, setAxis] = useState<'w' | 'h'>('w');
  const [lengthText, setLengthText] = useState('');
  const [showWalls, setShowWalls] = useState(true);
  const [view, setView] = useState<'angle' | 'top' | 'walk'>('angle');
  const [cutaway, setCutaway] = useState(true);
  const [rich, setRich] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [photoNote, setPhotoNote] = useState<{ text: string; state: 'working' | 'done' | 'error' } | null>(null);
  const onPhoto = useCallback((text: string, state: 'working' | 'done' | 'error') => {
    setPhotoNote({ text, state });
    if (state === 'error') setPhoto(false);
  }, []);
  const [eye, setEye] = useState<Eye | null>(null); // 사람 시점에서 서 있는 자리
  const [eyeHeight, setEyeHeight] = useState(1600); // 눈높이(mm)
  const [moveLocked, setMoveLocked] = useState(true); // 들어가 보기에서 가구 잠금(처음에는 잠겨 있다)
  const [viewNonce, setViewNonce] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [step, setStep] = useState<'check' | 'place'>('check');
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [pillars, setPillars] = useState<Rect[]>([]); // 평면도에 없어서 따로 더한 기둥·벽
  const [selectedPlacement, setSelectedPlacement] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null); // 지금 열려 있는 작업
  // 자리를 옮기거나 가구·평면도가 바뀌면 그려 둔 사진은 맞지 않으므로 닫는다.
  useEffect(() => { setPhoto(false); setPhotoNote(null); }, [eye, eyeHeight, view, placements, projectId]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]); // 저장된 작업 목록
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saveNote, setSaveNote] = useState<'' | 'saved' | 'error'>('');
  const run = useRef(0); // 평면도를 바꾸면 이전 평면도의 AI 응답은 버린다.
  const planDirty = useRef(false); // 평면도 이미지를 아직 저장하지 않았는지
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef<(() => void) | null>(null); // 아직 보내지 않은 저장
  const fileInput = useRef<HTMLInputElement>(null);

  const judgeWithAi = useCallback(async (src: Source, token: number) => {
    const candidates = src.analysis.resolve().candidates;
    if (candidates.length === 0) {
      setJudge({ kind: 'rule', reason: '벽이 끊긴 구간을 찾지 못했습니다.' });
      return;
    }
    setJudge({ kind: 'running' });
    if (!(await hasApiKey())) {
      if (run.current === token) {
        setJudge({ kind: 'rule', reason: 'API 키가 없어서 규칙으로 추정했습니다. .env 파일에 키를 저장한 뒤 "AI로 다시 판별"을 눌러 주세요.' });
      }
      return;
    }
    try {
      const sheets = buildSheets(src.canvas, src.analysis.width, src.analysis.height, candidates);
      const result = await classify(sheets, candidates.length);
      if (run.current !== token) return;
      setAiLabels(result.labels);
      setEdits({});
      setJudge({ kind: 'ai', model: result.model, tokens: result.usage.input + result.usage.output });
    } catch (e) {
      if (run.current !== token) return;
      const message = e instanceof ApiError ? e.message : 'AI 판별 중 문제가 생겼습니다.';
      setJudge({ kind: 'rule', reason: `${message} 지금은 규칙으로 추정한 결과입니다.` });
    }
  }, []);

  /** 평면도에 그려진 붙박이(싱크대·붙박이장 등)를 AI로 찾는다. */
  const findFixtures = useCallback(async (src: Source, token: number) => {
    setFixtureJudge({ kind: 'running' });
    if (!(await hasApiKey())) {
      if (run.current === token) setFixtureJudge({ kind: 'none', reason: 'API 키가 없어서 붙박이를 찾지 못했습니다. .env 파일에 키를 저장한 뒤 "붙박이 찾기"를 눌러 주세요.' });
      return;
    }
    try {
      const result = await detectFixtures(src.canvas);
      if (run.current !== token) return;
      setFixtures(result.fixtures);
      setFixtureJudge({ kind: 'ai', model: result.model, tokens: result.usage.input + result.usage.output });
    } catch (e) {
      if (run.current !== token) return;
      setFixtureJudge({ kind: 'none', reason: e instanceof ApiError ? e.message : '붙박이를 찾는 중 문제가 생겼습니다.' });
    }
  }, []);

  /** 평면도를 연다. from을 주면 저장해 둔 그 작업의 판별·크기·배치를 그대로 되살리고 AI를 다시 부르지 않는다. 없으면 새 작업이 된다. */
  const openFile = useCallback(async (file: Blob, name: string, from?: { id: string; state: ProjectState }) => {
    const saved = from?.state;
    const token = ++run.current;
    setError('');
    setBusy(true);
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      // "읽는 중" 문구가 화면에 그려진 뒤에 무거운 계산을 시작한다.
      await new Promise((resolve) => setTimeout(resolve, 30));
      const analysis = analyze(ctx.getImageData(0, 0, canvas.width, canvas.height));
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('이미지를 준비하지 못했습니다.');
      if (run.current !== token) return;
      const next: Source = { name, url: URL.createObjectURL(blob), canvas, analysis };
      setSource((prev) => { if (prev) URL.revokeObjectURL(prev.url); return next; });
      setProjectId(from?.id ?? crypto.randomUUID());
      setConfirmDelete(false);
      setPicked(null);
      setLengthText('');
      setSelectedPlacement(null);
      setEye(null);
      setView((v) => (v === 'walk' ? 'angle' : v));
      planDirty.current = !saved;
      setMmPerPx(saved?.mmPerPx ?? null);
      setPlacements(saved?.placements ?? []);
      setPillars(saved?.pillars ?? []);
      setStep(saved && saved.mmPerPx !== null && saved.placements.length > 0 ? 'place' : 'check');
      if (saved) {
        // 저장해 둔 붙박이를 그대로 쓴다. 붙박이 기능이 생기기 전에 저장한 작업이면 버튼으로 찾게 한다(자동으로 비용을 쓰지 않는다).
        setFixtures(saved.fixtures ?? null);
        setFixtureJudge(saved.fixtureJudge
          ? { kind: 'ai', ...saved.fixtureJudge }
          : saved.fixtures ? null : { kind: 'none', reason: '이 평면도에서는 아직 붙박이를 찾지 않았습니다.' });
      } else {
        setFixtures(null);
        void findFixtures(next, token);
      }
      if (saved && saved.candidateCount === analysis.resolve().candidates.length) {
        setAiLabels(saved.aiLabels);
        setEdits(saved.edits);
        setJudge(saved.judge
          ? { kind: 'ai', ...saved.judge }
          : { kind: 'rule', reason: '규칙으로 추정한 결과입니다. "AI로 다시 판별"을 누르면 AI가 판별합니다.' });
      } else {
        setAiLabels({});
        setEdits({});
        void judgeWithAi(next, token);
      }
    } catch (e) {
      if (run.current !== token) return;
      const detail = e instanceof Error ? e.message : '';
      setError(`이 이미지에서 벽을 읽지 못했습니다. 벽이 단색으로 칠해진 평면도 캡처인지 확인해 주세요.${detail ? ` (${detail})` : ''}`);
    } finally {
      if (run.current === token) setBusy(false);
    }
  }, [judgeWithAi, findFixtures]);

  /** 저장해 둔 작업을 연다. */
  const openSaved = useCallback(async (id: string) => {
    const state = await loadProject(id);
    const res = await fetch(planUrl(id));
    if (!res.ok) throw new Error('저장된 평면도를 받지 못했습니다.');
    await openFile(await res.blob(), state.name, { id, state });
  }, [openFile]);

  // 저장해 둔 작업이 있으면, 기본으로 정해 둔 작업을 되살린다.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { current, projects: list } = await listProjects();
        if (!alive) return;
        setProjects(list);
        if (current) await openSaved(current);
      } catch (e) {
        if (alive) setError(e instanceof ApiError ? e.message : '저장된 작업을 불러오지 못했습니다.');
      } finally {
        if (alive) setRestoring(false);
      }
    })();
    return () => { alive = false; };
  }, [openSaved]);

  // 바뀔 때마다 조금 기다렸다가 저장한다. 저장은 한 번에 하나씩, 순서대로.
  useEffect(() => {
    if (!source || !projectId || restoring || judge?.kind === 'running') return;
    const state: ProjectState = {
      version: 1,
      name: source.name,
      candidateCount: source.analysis.resolve().candidates.length,
      aiLabels, edits,
      judge: judge?.kind === 'ai' ? { model: judge.model, tokens: judge.tokens } : null,
      mmPerPx, placements,
      fixtures,
      ...(pillars.length > 0 ? { pillars } : {}),
      fixtureJudge: fixtureJudge?.kind === 'ai' ? { model: fixtureJudge.model, tokens: fixtureJudge.tokens } : null,
    };
    const save = () => {
      if (pending.current === save) pending.current = null;
      saving.current = saving.current.then(async () => {
        try {
          const withPlan = planDirty.current;
          await saveProject(projectId, state, withPlan ? source.canvas.toDataURL('image/png').split(',')[1] : undefined);
          if (withPlan) planDirty.current = false;
          const info: ProjectInfo = { id: projectId, name: state.name, placements: state.placements.length, savedAt: new Date().toISOString() };
          setProjects((list) => (list.some((p) => p.id === projectId) ? list.map((p) => (p.id === projectId ? info : p)) : [info, ...list]));
          setSaveNote('saved');
        } catch {
          setSaveNote('error');
        }
      });
    };
    pending.current = save;
    const timer = setTimeout(() => { if (pending.current === save) save(); }, 500);
    return () => clearTimeout(timer);
  }, [source, projectId, restoring, judge, aiLabels, edits, mmPerPx, placements, fixtures, fixtureJudge, pillars]);

  /** 아직 보내지 않은 저장을 지금 보내고 끝나기를 기다린다(다른 작업으로 넘어가기 전에). */
  const flush = useCallback(async () => {
    pending.current?.();
    await saving.current;
  }, []);

  /** 사용자가 새 평면도를 넣었을 때. 지금 작업은 저장해 두고 새 작업으로 연다. */
  const requestOpen = useCallback((file: File) => {
    void (async () => { await flush(); await openFile(file, file.name); })();
  }, [flush, openFile]);

  /** 저장해 둔 다른 작업으로 바꾼다. 다음에 앱을 열 때도 그 작업이 뜬다. */
  const switchTo = async (id: string) => {
    if (id === projectId) return;
    setError('');
    try {
      await flush();
      await openSaved(id);
      await setCurrentProject(id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '저장된 작업을 불러오지 못했습니다.');
    }
  };

  /** 지금 작업을 지우고, 남은 작업이 있으면 가장 최근 것을 연다. */
  const removeProject = async () => {
    if (!projectId) return;
    const id = projectId;
    setError('');
    try {
      pending.current = null; // 지울 작업은 더 저장하지 않는다.
      await saving.current;
      if (projects.some((p) => p.id === id)) await deleteProject(id);
      const rest = projects.filter((p) => p.id !== id);
      setProjects(rest);
      setConfirmDelete(false);
      if (rest[0]) {
        await openSaved(rest[0].id);
        await setCurrentProject(rest[0].id);
      } else {
        run.current++;
        setSource((prev) => { if (prev) URL.revokeObjectURL(prev.url); return null; });
        setProjectId(null);
        setPlacements([]);
        setPillars([]);
        setSelectedPlacement(null);
        setSaveNote('');
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '작업을 지우지 못했습니다.');
    }
  };

  // 캡처를 복사해서 바로 붙여넣을 수 있게 한다(이 화면이 보일 때만).
  useEffect(() => {
    if (!active) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (file) { e.preventDefault(); requestOpen(file); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [active, requestOpen]);

  const labels = useMemo(() => ({ ...aiLabels, ...edits }), [aiLabels, edits]);
  const resolved = useMemo(() => source?.analysis.resolve(labels) ?? null, [source, labels]);
  /** 인식한 벽에 따로 더한 기둥을 합친 것. 3D로 세울 때도, 겹침·거리 계산에서도 벽으로 친다. */
  const walls = useMemo(() => (source ? [...source.analysis.walls, ...pillars] : []), [source, pillars]);
  const plan = useMemo(() => (source ? { ...source.analysis, walls } : null), [source, walls]);

  const selectedRoom = useMemo(() => {
    if (!resolved || !picked) return undefined;
    return resolved.rooms.find((room) => room.rects.some(
      (r) => picked.x >= r.x && picked.x < r.x + r.w && picked.y >= r.y && picked.y < r.y + r.h,
    ));
  }, [resolved, picked]);

  // 크기를 맞추기 전에는 집의 긴 변을 10m로 가정해서 3D를 보여 준다.
  const provisional = useMemo(() => {
    if (!source) return 1;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const w of source.analysis.walls) {
      x0 = Math.min(x0, w.x); y0 = Math.min(y0, w.y);
      x1 = Math.max(x1, w.x + w.w); y1 = Math.max(y1, w.y + w.h);
    }
    return 10000 / Math.max(x1 - x0, y1 - y0, 1);
  }, [source]);
  const scale = mmPerPx ?? provisional;

  // 사람 시점에서 방마다 깔 바닥: 평면도 그림의 방 바닥 색에서 읽는다(붙박이 자리는 빼고).
  const pixels = useMemo(() => {
    if (!source) return null;
    const { canvas } = source;
    return canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height);
  }, [source]);
  const finishes = useMemo(
    () => (pixels && resolved ? roomFinishes(pixels, resolved.rooms, fixtures ?? []) : NO_FINISHES),
    [pixels, resolved, fixtures],
  );

  // ── 붙박이 ──
  const activeFixtures = useMemo(() => (fixtures ?? []).filter((f) => f.active), [fixtures]);
  const toggleFixture = (index: number) => {
    setFixtures((list) => list && list.map((f, i) => (i === index ? { ...f, active: !f.active } : f)));
  };

  // ── 가구 배치 ──
  const byId = useMemo(() => new Map((furniture ?? []).map((f) => [f.id, f])), [furniture]);

  // 지워진 가구의 배치는 함께 뺀다(가구 목록을 제대로 불러왔을 때만).
  useEffect(() => {
    if (!furniture || restoring) return;
    setPlacements((ps) => {
      const next = ps.filter((p) => furniture.some((f) => f.id === p.furnitureId));
      return next.length === ps.length ? ps : next;
    });
  }, [furniture, restoring]);

  const placedBase = useMemo<Placed[]>(() => {
    if (mmPerPx === null) return [];
    return placements.flatMap((p) => {
      const f = byId.get(p.furnitureId);
      return f?.dims ? [{ placement: p, furniture: f, footprint: footprint(p, f.dims, mmPerPx) }] : [];
    });
  }, [placements, byId, mmPerPx]);

  const issues = useMemo(() => {
    if (!source || !resolved || mmPerPx === null) return new Map<string, Issue[]>();
    return findIssues(placedBase, walls, resolved.openings, mmPerPx, activeFixtures);
  }, [placedBase, source, walls, resolved, mmPerPx, activeFixtures]);

  const placed = useMemo<PlacedView[]>(
    () => placedBase.map((v) => ({ ...v, state: severity(issues.get(v.placement.id)) })),
    [placedBase, issues],
  );

  const placing = step === 'place' && mmPerPx !== null;
  const selectedView = placing ? placed.find((v) => v.placement.id === selectedPlacement) ?? null : null;

  const windows = useMemo(() => resolved?.openings.filter((o) => o.type === 'window') ?? [], [resolved]);
  const doorGaps = useMemo(() => resolved?.openings.filter((o) => o.type === 'door') ?? [], [resolved]);

  const guides = useMemo(() => {
    if (!selectedView || !source || mmPerPx === null) return [];
    // 높이가 달라 옆에 있다고 할 수 없는 가구(밑에 깔린 가구, 머리 위에 걸린 것)는 거리 재는 데서 뺀다.
    const span = (v: Placed) => { const low = v.placement.lift ?? 0; return [low, low + v.furniture.dims!.height]; };
    const [low, high] = span(selectedView);
    const others = placedBase
      .filter((v) => v.placement.id !== selectedView.placement.id && span(v)[0] < high - 5 && span(v)[1] > low + 5);
    const obstacles: Obstacle[] = [
      ...walls.map((w) => rectObstacle(w, 'wall')),
      ...windows.map((w) => rectObstacle(w, 'window')),
      // 문은 지나다니는 곳이지만 닫으면 벽과 같은 면이라, 거리는 문까지 잰다(뚫린 통로는 그냥 지나간다).
      ...doorGaps.map((d) => rectObstacle(d, 'door')),
      // 붙박이보다 높이 띄운 가구(벽걸이 등)는 그 붙박이를 옆에 있는 것으로 보지 않는다.
      ...activeFixtures.filter((fx) => low < fx.heightMm).map((fx) => rectObstacle(fx, 'fixture', fx.name)),
      ...others.map((v): Obstacle => ({ shape: corners(v.footprint), kind: 'furniture', name: v.furniture.name })),
    ];
    return clearances(selectedView.footprint, obstacles, mmPerPx);
  }, [selectedView, placedBase, source, walls, windows, doorGaps, activeFixtures, mmPerPx]);

  /** 고른 가구 밑에 있는 다른 가구의 윗면 높이(mm). 올려놓을 높이로 쓴다. */
  const restBelow = useMemo(
    () => (selectedView && mmPerPx !== null ? Math.min(LIFT_MAX_MM, restHeight(selectedView, placedBase, mmPerPx)) : 0),
    [selectedView, placedBase, mmPerPx],
  );

  // ── 사람 시점 ──
  const walking = view === 'walk' && eye !== null && mmPerPx !== null;
  /** 들어가 보기에서 가구가 잠겨 있는지. 둘러보려고 누르고 끌다가 가구가 딸려 움직이지 않게 한다. */
  const frozen = walking && moveLocked;
  /** 설 수 있는 바닥과, 가까이 붙어 설 수 없는 것(벽·바깥 창·붙박이) */
  const grounds = useMemo(
    () => (resolved ? [...resolved.rooms.flatMap((room) => room.rects), ...resolved.openings.filter((o) => !(o.type === 'window' && o.exterior))] : []),
    [resolved],
  );
  const standBlocks = useMemo(
    () => (source ? [...walls, ...windows.filter((w) => w.exterior), ...activeFixtures] : []),
    [source, walls, windows, activeFixtures],
  );

  /** 설 수 있는 자리면 (벽에서 조금 뗀) 그 자리를, 벽 속·집 밖·가구 위면 null을 돌려준다. from을 주면 이미 그 가구 자리 안에 서 있는 경우는 막지 않는다(빠져나올 수 있게). */
  const clearSpot = useCallback((x: number, y: number, marginMm: number, from?: { x: number; y: number }) => {
    if (mmPerPx === null) return null;
    const spot = standClear(x, y, standBlocks, marginMm / mmPerPx);
    if (!spot) return null;
    if (!grounds.some((r) => spot.x >= r.x && spot.x <= r.x + r.w && spot.y >= r.y && spot.y <= r.y + r.h)) return null;
    const near = 100 / mmPerPx;
    // 머리 위에 걸린 것(벽걸이 에어컨 등) 밑으로는 지나다닐 수 있다.
    if (placedBase.some((v) => (v.placement.lift ?? 0) < HEAD_CLEAR_MM && insideFootprint(v.footprint, spot.x, spot.y, near) && !(from && insideFootprint(v.footprint, from.x, from.y, near)))) return null;
    return spot;
  }, [mmPerPx, standBlocks, grounds, placedBase]);

  /** 그 자리에 가서 선다(바닥이나 평면도를 눌렀을 때). */
  const standAt = useCallback((x: number, y: number) => {
    const spot = clearSpot(x, y, STAND_MARGIN_MM);
    if (spot) setEye((e) => e && { ...e, ...spot });
  }, [clearSpot]);

  /** 키보드로 걷는다. 비스듬히 막히면 벽이나 가구를 따라 미끄러지듯 움직인다. */
  const walkBy = useCallback((dx: number, dy: number, dyaw: number) => {
    setEye((e) => {
      if (!e || mmPerPx === null) return e;
      const yaw = dyaw ? normalizeAngle(e.yaw + dyaw) : e.yaw;
      const at = walkFrom(e, dx, dy, WALK_STEP_MM / mmPerPx, (x, y, from) => clearSpot(x, y, WALK_MARGIN_MM, from));
      return at.x === e.x && at.y === e.y && yaw === e.yaw ? e : { ...at, yaw };
    });
  }, [clearSpot, mmPerPx]);

  const look = useCallback((yaw: number) => setEye((e) => e && { ...e, yaw }), []);

  /** 방 안으로 들어간다. 처음에는 고른 가구(없으면 놓인 가구, 그것도 없으면 가장 넓은 방)가 있는 방의 구석에 선다. */
  const enterWalk = () => {
    if (!resolved || mmPerPx === null) return;
    if (!eye) {
      const anchor = selectedView?.placement ?? placedBase[0]?.placement;
      const holds = (room: { rects: { x: number; y: number; w: number; h: number }[] }) =>
        !!anchor && room.rects.some((r) => anchor.x >= r.x && anchor.x <= r.x + r.w && anchor.y >= r.y && anchor.y <= r.y + r.h);
      const room = resolved.rooms.find(holds) ?? [...resolved.rooms].sort((a, b) => b.area - a.area)[0];
      if (!room) return;
      setEye(firstStand(room.rects, standBlocks, placedBase.filter((v) => (v.placement.lift ?? 0) < HEAD_CLEAR_MM).map((v) => v.footprint), mmPerPx));
    }
    setView('walk');
    setViewNonce((n) => n + 1);
  };

  const addPlacement = (f: Furniture) => {
    if (!resolved || !source || !f.dims) return;
    // 가장 넓은 방의 가장 큰 칸 가운데에 놓는다. 이미 그 자리에 있으면 조금 비켜서.
    const room = [...resolved.rooms].sort((a, b) => b.area - a.area)[0];
    const spot = room ? [...room.rects].sort((a, b) => b.w * b.h - a.w * a.h)[0] : { x: 0, y: 0, w: source.analysis.width, h: source.analysis.height };
    let x = spot.x + spot.w / 2, y = spot.y + spot.h / 2;
    const nudge = 300 / (mmPerPx ?? 10);
    while (placements.some((p) => Math.hypot(p.x - x, p.y - y) < nudge / 2)) { x += nudge; y += nudge; }
    const id = crypto.randomUUID();
    setPlacements((ps) => [...ps, { id, furnitureId: f.id, x, y, angle: 0 }]);
    setSelectedPlacement(id);
  };

  /** 가구를 옮긴다. snap이면 벽이나 다른 가구의 면 가까이에서 딱 붙인다. */
  const movePlacement = useCallback((id: string, x: number, y: number, snap = true) => {
    if (!source || mmPerPx === null) return;
    const { width, height } = source.analysis;
    setPlacements((ps) => ps.map((p) => {
      if (p.id !== id) return p;
      const moved = { ...p, x: Math.min(width, Math.max(0, x)), y: Math.min(height, Math.max(0, y)) };
      const dims = byId.get(p.furnitureId)?.dims;
      if (!snap || !dims) return moved;
      const others = ps.flatMap((o) => {
        const od = o.id === id ? null : byId.get(o.furnitureId)?.dims;
        return od ? [footprint(o, od, mmPerPx)] : [];
      });
      return { ...moved, ...snapCentre(footprint(moved, dims, mmPerPx), [...walls, ...windows, ...activeFixtures], others, mmPerPx) };
    }));
  }, [source, walls, mmPerPx, byId, windows, activeFixtures]);

  const setAngle = useCallback((id: string, angle: number) => {
    setPlacements((ps) => ps.map((p) => (p.id === id ? { ...p, angle: normalizeAngle(angle) } : p)));
  }, []);

  /** 손잡이를 끌 때: 5도 단위로 움직이고 45도 배수 근처에서는 딱 맞춘다. */
  /** 바닥에서 띄운 높이(mm)를 정한다. 0이면 바닥에 놓는다. */
  const setLift = useCallback((id: string, mm: number) => {
    const lift = Math.min(LIFT_MAX_MM, Math.max(0, Math.round(mm)));
    setPlacements((ps) => ps.map((p) => {
      if (p.id !== id) return p;
      const { lift: _old, ...rest } = p;
      return lift > 0 ? { ...rest, lift } : rest;
    }));
  }, []);

  const turnPlacement = useCallback((id: string, angle: number) => setAngle(id, snapAngle(angle)), [setAngle]);

  /** 고른 가구의 한 면과 그 앞에 있는 것 사이의 간격을 mm로 정한다. 가구가 그 방향으로 밀리거나 당겨진다. */
  const setGap = (side: Guide['side'], mm: number) => {
    const g = guides.find((x) => x.side === side);
    if (!g || !selectedView || mmPerPx === null) return;
    const at = moveForGap(selectedView.footprint, g, Math.min(6000, Math.max(0, mm)), mmPerPx);
    movePlacement(selectedView.placement.id, at.x, at.y, false);
  };

  const removePlacement = (id: string) => {
    setPlacements((ps) => ps.filter((p) => p.id !== id));
    setSelectedPlacement(null);
  };

  const onSceneKey = (e: React.KeyboardEvent) => {
    const p = selectedView?.placement;
    if (!p || mmPerPx === null) return;
    if (frozen && e.key !== 'Escape') return; // 잠겨 있으면 키로도 옮기거나 빼지 않는다.
    const d = (e.shiftKey ? 100 : 10) / mmPerPx;
    if (e.key === 'ArrowLeft') movePlacement(p.id, p.x - d, p.y, false);
    else if (e.key === 'ArrowRight') movePlacement(p.id, p.x + d, p.y, false);
    else if (e.key === 'ArrowUp') movePlacement(p.id, p.x, p.y - d, false);
    else if (e.key === 'ArrowDown') movePlacement(p.id, p.x, p.y + d, false);
    else if (e.code === 'KeyR') setAngle(p.id, p.angle + (e.shiftKey ? -15 : 15));
    else if (e.key === 'Delete' || e.key === 'Backspace') removePlacement(p.id);
    else if (e.key === 'Escape') setSelectedPlacement(null);
    else return;
    e.preventDefault();
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
    if (file) requestOpen(file);
  };
  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); setDragging(true); },
    onDragLeave: () => setDragging(false),
    onDrop,
  };

  const cycle = (c: Candidate) => setEdits((prev) => ({ ...prev, [c.index]: CYCLE[c.type] }));

  const lengthMm = Number(lengthText);
  const lengthValid = Number.isFinite(lengthMm) && lengthMm >= 300 && lengthMm <= 30000;
  const applyScale = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoom || !lengthValid) return;
    setMmPerPx(lengthMm / (axis === 'w' ? selectedRoom.w : selectedRoom.h));
  };

  const picker = (
    <input
      ref={fileInput} type="file" accept="image/*" hidden
      onChange={(e) => { const f = e.target.files?.[0]; if (f) requestOpen(f); e.target.value = ''; }}
    />
  );

  if (!source || !resolved) {
    return (
      <div className={`landing${dragging ? ' dragging' : ''}`} {...dropHandlers}>
        {picker}
        <div className="dropzone">
          <h1>평면도 넣기</h1>
          <p className="pitch">평면도 캡처를 넣으면 벽과 문, 창을 찾아 3D로 세웁니다.</p>
          <button type="button" className="primary" disabled={busy || restoring} onClick={() => fileInput.current?.click()}>
            {restoring ? '저장된 작업을 확인하는 중입니다' : busy ? '평면도를 읽는 중입니다' : '평면도 이미지 고르기'}
          </button>
          <p className="hint">이미지를 여기로 끌어다 놓거나, 캡처한 뒤 바로 붙여넣어도 됩니다.</p>
          <p className="hint">벽이 단색으로 칠해진 평면도가 잘 읽힙니다. 선과 치수만 있는 건축 도면은 아직 읽지 못합니다.</p>
          {error && <p className="error" role="alert">{error}</p>}
        </div>
      </div>
    );
  }

  const aiRunning = judge?.kind === 'running' || fixtureJudge?.kind === 'running';
  const doors = resolved.openings.filter((o) => o.type === 'door').length;
  const windowCount = resolved.openings.length - doors;
  const collideCount = placed.filter((v) => v.state === 'collide').length;
  const warnCount = placed.filter((v) => v.state === 'warn').length;
  const nameOf = (placementId: string) => placed.find((v) => v.placement.id === placementId)?.furniture.name ?? '다른 가구';

  return (
    <div className={`app${dragging ? ' dragging' : ''}`} {...dropHandlers}>
      {picker}
      <header className="topbar">
        <div className="steps">
          <button type="button" aria-pressed={!placing} onClick={() => setStep('check')}>1 인식 확인</button>
          <button
            type="button" aria-pressed={placing} disabled={mmPerPx === null}
            title={mmPerPx === null ? '방 크기를 먼저 맞춰 주세요' : undefined} onClick={() => setStep('place')}
          >2 가구 배치</button>
        </div>
        <select
          className="project-pick" aria-label="저장된 평면도 고르기" value={projectId ?? ''}
          disabled={busy || aiRunning} title={aiRunning ? 'AI가 판별하는 동안에는 바꿀 수 없습니다' : '저장해 둔 다른 평면도로 바꿉니다'}
          onChange={(e) => void switchTo(e.target.value)}
        >
          {projectId && !projects.some((p) => p.id === projectId) && <option value={projectId}>{source.name}</option>}
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name}{p.placements > 0 ? ` · 가구 ${p.placements}점` : ''}</option>
          ))}
        </select>
        <span className="spacer" />
        {saveNote === 'saved' && !confirmDelete && <span className="fine">자동 저장됨</span>}
        {saveNote === 'error' && <span className="error" role="alert">저장하지 못했습니다. 서버가 켜져 있는지 확인해 주세요.</span>}
        {error && <span className="error" role="alert">{error}</span>}
        {confirmDelete ? (
          <span className="confirm" role="alertdialog" aria-label="평면도 지우기 확인">
            {source.name}과(와) 여기에 놓아 둔 가구 {placements.length}점의 배치를 지웁니다. 되돌릴 수 없습니다.
            <button type="button" className="danger" onClick={() => void removeProject()}>지우기</button>
            <button type="button" onClick={() => setConfirmDelete(false)}>취소</button>
          </span>
        ) : (
          <>
            <button type="button" disabled={busy || aiRunning} onClick={() => setConfirmDelete(true)}>이 평면도 지우기</button>
            <button type="button" disabled={busy || aiRunning} onClick={() => fileInput.current?.click()}>
              {busy ? '읽는 중' : '새 평면도 열기'}
            </button>
          </>
        )}
      </header>

      <main className="workspace">
        <section className="pane">
          <div className="bar">
            <h2>{placing ? '배치도' : '인식 결과'}</h2>
            <span className="spacer" />
            <label><input type="checkbox" checked={showWalls} onChange={(e) => setShowWalls(e.target.checked)} /> 벽 표시</label>
          </div>
          <div className="plan-wrap">
            <Plan2D
              imageUrl={source.url} analysis={plan ?? source.analysis} resolved={resolved}
              selectedRoom={selectedRoom} showWalls={showWalls}
              mode={placing ? 'place' : 'check'} locked={frozen} fixtures={fixtures ?? []} placed={placed} selectedPlacement={selectedView?.placement.id ?? null}
              eye={walking ? eye : null} eyeRadius={Math.max(180 / scale, source.analysis.width / 160)} onStand={standAt}
              onToggleFixture={toggleFixture} onSelectRoom={setPicked} onCycle={cycle}
              guides={guides}
              onSelectPlacement={setSelectedPlacement} onMovePlacement={movePlacement} onKeyDown={onSceneKey}
            />
          </div>
          <div className="legend">
            <span><i className="sw wall" />벽</span>
            <span><i className="sw door" />문</span>
            <span><i className="sw window" />창</span>
            <span><i className="sw fixture" />붙박이</span>
            {placing
              ? <span><i className="sw placed" />가구 (굵은 변이 앞)</span>
              : <span><i className="sw open" />없음</span>}
            {walking && <span><i className="sw eye" />서 있는 자리 (끌어서 옮김)</span>}
          </div>
        </section>

        <section className="pane">
          <div className="bar">
            <h2>3D</h2>
            {mmPerPx === null && <span className="badge">크기 미확정</span>}
            <span className="spacer" />
            <button type="button" aria-pressed={view === 'angle' || (view === 'walk' && !walking)} onClick={() => { setView('angle'); setViewNonce((n) => n + 1); }}>비스듬히 보기</button>
            <button type="button" aria-pressed={view === 'top'} onClick={() => { setView('top'); setViewNonce((n) => n + 1); }}>위에서 보기</button>
            <button
              type="button" aria-pressed={walking} disabled={mmPerPx === null}
              title={mmPerPx === null ? '방 크기를 먼저 맞춰 주세요' : '방 안에 서서 사람 눈높이로 봅니다'} onClick={enterWalk}
            >들어가 보기</button>
            {!walking && (
              <label title="방 안을 가리는 카메라 쪽 벽을 낮춰서 보여 줍니다">
                <input type="checkbox" checked={cutaway} onChange={(e) => setCutaway(e.target.checked)} /> 앞쪽 벽 낮추기
              </label>
            )}
            <label title="구석 음영과 색감 보정을 넣고, 들어가 보기에서는 창으로 드는 햇빛을 그립니다. 실험 중인 기능입니다.">
              <input type="checkbox" checked={rich} onChange={(e) => setRich(e.target.checked)} /> 실감 표현 (실험)
            </label>
            {walking && (
              <button
                type="button" aria-pressed={photo} title="지금 보는 장면을 빛 반사까지 계산해서 사진처럼 그립니다. 실험 중인 기능입니다."
                onClick={() => { setPhotoNote(null); setPhoto((v) => !v); }}
              >{photo ? '사진 닫기' : '사진처럼 보기 (실험)'}</button>
            )}
            {walking && placing && (
              <button
                type="button" className="lock" aria-pressed={moveLocked}
                aria-label={moveLocked ? '가구 잠금 켜짐. 누르면 가구를 옮길 수 있게 풉니다.' : '가구 잠금 꺼짐. 누르면 가구가 움직이지 않게 잠급니다.'}
                title={moveLocked ? '가구가 잠겨 있습니다. 누르면 끌어서 옮길 수 있게 풉니다.' : '가구를 끌어서 옮길 수 있습니다. 누르면 잠급니다.'}
                onClick={() => setMoveLocked((v) => !v)}
              >
                <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                  <rect x="3" y="7" width="10" height="7.5" rx="1.5" fill="currentColor" />
                  <path d={moveLocked ? 'M5.2 7V4.8a2.8 2.8 0 0 1 5.6 0V7' : 'M5.2 7V4.8a2.8 2.8 0 0 1 5.6 0'} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
                {moveLocked ? '가구 잠김' : '가구 이동'}
              </button>
            )}
            {walking && (
              <label className="eye-height">
                눈높이
                <input
                  type="range" min={1000} max={1900} step={50} value={eyeHeight}
                  aria-valuetext={`${eyeHeight / 10}cm`} onChange={(e) => setEyeHeight(Number(e.target.value))}
                />
                {eyeHeight / 10}cm
              </label>
            )}
          </div>
          <Scene3D
            imageUrl={source.url} analysis={plan ?? source.analysis} resolved={resolved}
            mmPerPx={scale} view={view} viewNonce={viewNonce} eye={walking ? eye : null} eyeHeight={eyeHeight}
            fixtures={activeFixtures} finishes={finishes} placed={placed} selectedId={selectedView?.placement.id ?? null} guides={guides} editable={placing && !frozen} cutaway={cutaway} rich={rich} photo={photo && walking} onPhoto={onPhoto}
            onSelect={setSelectedPlacement} onMove={movePlacement} onTurn={turnPlacement} onLook={look} onStand={standAt} onWalk={walkBy} onKeyDown={onSceneKey}
          />
          <div className="legend">
            {walking && photoNote?.state === 'error'
              ? <span role="alert" className="error">{photoNote.text}</span>
              : photo && walking
              ? <span role="status">사진처럼 보기: {photoNote?.text ?? '준비하는 중'}. 자리를 옮기려면 "사진 닫기"를 누르세요.</span>
              : walking
              ? <span>끌어서 둘러보고, 바닥을 누르거나 W·A·S·D 키로 걷습니다. ←·→ 키는 방향 돌리기, Shift는 빠르게.{placing && (frozen ? ' 가구는 잠겨 있습니다. 옮기려면 위의 자물쇠를 눌러 푸세요.' : ' 가구를 끌어서 옮길 수 있습니다.')}</span>
              : placing
                ? <span>가구를 끌어서 옮기고, 모서리의 파란 손잡이를 끌어서 돌립니다. 빈 곳을 끌면 시점이 돕니다.</span>
                : <span>끌면 돌아가고, 휠로 확대하고, 오른쪽 버튼으로 끌면 옮겨집니다.</span>}
          </div>
        </section>

        {placing ? (
          <aside className="side">
            <section>
              <h2>가구 놓기</h2>
              {furniture === null && <p className="hint">가구 목록을 불러오지 못했습니다. 서버가 켜져 있는지 확인해 주세요.</p>}
              {furniture?.length === 0 && <p className="hint">등록한 가구가 없습니다. 위의 가구 탭에서 먼저 가구를 등록해 주세요.</p>}
              {furniture && furniture.length > 0 && (
                <>
                  <p className="hint">누르면 가장 넓은 방 가운데에 놓입니다. 같은 가구를 여러 번 놓을 수 있습니다.</p>
                  <ul className="tray">
                    {furniture.map((f) => (
                      <li key={f.id}>
                        <button type="button" className="furn-card" disabled={!f.dims} onClick={() => addPlacement(f)}>
                          <img src={cutoutUrl(f.id)} alt="" />
                          <span className="furn-card-text">
                            <b>{f.name}</b>
                            <span>{f.dims ? `${fmt(f.dims.width)} × ${fmt(f.dims.depth)} × ${fmt(f.dims.height)}mm` : '크기 미입력 (가구 탭에서 입력)'}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>

            <section>
              <h2>고른 가구</h2>
              {!selectedView && <p className="hint">방에 놓인 가구를 누르면 옮기거나 돌릴 수 있습니다.</p>}
              {selectedView && (
                <>
                  <p className="count">{selectedView.furniture.name}</p>
                  {(issues.get(selectedView.placement.id) ?? []).map((issue, i) => (
                    <p key={i} className={issue.kind === 'door' ? 'status warn' : 'error'} role="status">
                      {issue.kind === 'wall' && '벽과 겹칩니다.'}
                      {issue.kind === 'window' && '창과 겹칩니다.'}
                      {issue.kind === 'fixture' && `${issue.name}와(과) 겹칩니다.`}
                      {issue.kind === 'furniture' && `${nameOf(issue.other)}와(과) 겹칩니다.`}
                      {issue.kind === 'door' && `문 앞 ${DOOR_CLEAR_MM / 10}cm 안에 있습니다. 문을 여닫기 어려울 수 있습니다.`}
                    </p>
                  ))}
                  <ul className="gaps">
                    {(['front', 'back', 'left', 'right'] as const).map((side) => {
                      const g = guides.find((x) => x.side === side);
                      return (
                        <li key={side}>
                          <span className="gap-side">{SIDE_LABEL[side]}</span>
                          {g ? (
                            <>
                              <GapInput label={`${SIDE_LABEL[side]} 간격(mm)`} value={g.mm} onCommit={(mm) => setGap(side, mm)} />
                              <span className="gap-unit">mm</span>
                              <span className={g.name ? 'gap-to long' : 'gap-to'}>{gapText(g)}</span>
                            </>
                          ) : <span className="gap-none">6m 안에 아무것도 없음</span>}
                        </li>
                      );
                    })}
                  </ul>
                  <p className="fine">숫자를 고치고 Enter를 누르면 그 간격이 되도록 가구가 옮겨집니다.</p>
                  <div className="turn">
                    <label className="field">
                      <span>각도 (도)</span>
                      <NumberInput label="가구 각도(도)" value={selectedView.placement.angle} onChange={(a) => setAngle(selectedView.placement.id, a)} />
                    </label>
                    <button type="button" onClick={() => setAngle(selectedView.placement.id, selectedView.placement.angle - 15)}>−15°</button>
                    <button type="button" onClick={() => setAngle(selectedView.placement.id, selectedView.placement.angle + 15)}>+15°</button>
                    <button type="button" onClick={() => setAngle(selectedView.placement.id, selectedView.placement.angle + 90)}>90° 돌리기</button>
                  </div>
                  <div className="turn">
                    <label className="field">
                      <span>높이 (mm)</span>
                      <NumberInput label="바닥에서 띄운 높이(mm)" value={selectedView.placement.lift ?? 0} onChange={(mm) => setLift(selectedView.placement.id, mm)} />
                    </label>
                    <button type="button" disabled={restBelow === 0 || restBelow === (selectedView.placement.lift ?? 0)} onClick={() => setLift(selectedView.placement.id, restBelow)}>
                      아래 가구 위에 올리기{restBelow > 0 ? ` (${fmt(restBelow)}mm)` : ''}
                    </button>
                    <button type="button" disabled={!selectedView.placement.lift} onClick={() => setLift(selectedView.placement.id, 0)}>바닥에 내리기</button>
                  </div>
                  <p className="fine">다른 가구 위에 올리거나 벽에 거는 것은 높이를 띄웁니다. 높이가 달라 서로 닿지 않으면 겹침으로 보지 않습니다.</p>
                  <button type="button" onClick={() => removePlacement(selectedView.placement.id)}>방에서 빼기</button>
                  <p className="fine">가구를 고른 뒤 화살표 키로 1cm씩(Shift와 함께 10cm씩) 옮기고, R 키로 15도씩 돌리고, Delete 키로 뺄 수 있습니다.</p>
                </>
              )}
            </section>

            <section>
              <h2>배치 상태</h2>
              <p className="count">놓은 가구 {placed.length}점</p>
              {placed.length > 0 && collideCount === 0 && warnCount === 0 && <p className="status">겹치는 곳이 없습니다.</p>}
              {collideCount > 0 && <p className="error">겹치는 가구 {collideCount}점 (빨간색)</p>}
              {warnCount > 0 && <p className="status warn">문 앞을 막는 가구 {warnCount}점 (주황색)</p>}
              <p className="fine">벽과 가구 사이 거리는 벽 인식 오차만큼(보통 1~2cm) 다를 수 있습니다.</p>
            </section>
          </aside>
        ) : (
          <aside className="side">
            <section>
              <h2>문과 창</h2>
              <p className="count">문 {doors}곳 · 창 {windowCount}곳 · 방 {resolved.rooms.length}개</p>
              {judge?.kind === 'running' && <p className="status">AI가 문과 창을 판별하고 있습니다.</p>}
              {judge?.kind === 'ai' && (
                <p className="status">AI가 판별했습니다. <span className="fine">{judge.model} · 토큰 {judge.tokens.toLocaleString('ko-KR')}개</span></p>
              )}
              {judge?.kind === 'rule' && <p className="status warn">{judge.reason}</p>}
              <p className="hint">틀린 곳은 평면도에서 그 구간을 누르세요. 누를 때마다 문, 창, 없음 순서로 바뀝니다.</p>
              <button type="button" disabled={judge?.kind === 'running'} onClick={() => void judgeWithAi(source, run.current)}>
                AI로 다시 판별
              </button>
            </section>

            <section>
              <h2>붙박이</h2>
              {fixtureJudge?.kind === 'running' && <p className="status">AI가 싱크대, 붙박이장 같은 붙박이를 찾고 있습니다.</p>}
              {fixtures && <p className="count">붙박이 {fixtures.length}개 · 장애물 {activeFixtures.length}개</p>}
              {fixtureJudge?.kind === 'ai' && (
                <p className="status">AI가 찾았습니다. <span className="fine">{fixtureJudge.model} · 토큰 {fixtureJudge.tokens.toLocaleString('ko-KR')}개</span></p>
              )}
              {fixtureJudge?.kind === 'none' && <p className="status warn">{fixtureJudge.reason}</p>}
              {fixtures && fixtures.length > 0 && (
                <>
                  <p className="hint">장애물로 치지 않을 것은 체크를 끄세요. 평면도에서 눌러도 됩니다. 이름과 높이는 AI가 그림을 보고 짐작한 값입니다.</p>
                  <ul className="fixture-list">
                    {fixtures.map((f, i) => (
                      <li key={i}>
                        <label>
                          <input type="checkbox" checked={f.active} onChange={() => toggleFixture(i)} />
                          <span>{f.name}{!f.sure && <span className="fine"> 추측</span>}</span>
                          <span className="fine">
                            {mmPerPx !== null && `${fmt(f.w * mmPerPx)} × ${fmt(f.h * mmPerPx)} · `}높이 {fmt(f.heightMm)}mm
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <button type="button" disabled={fixtureJudge?.kind === 'running'} onClick={() => void findFixtures(source, run.current)}>
                {fixtures ? '붙박이 다시 찾기' : '붙박이 찾기'}
              </button>
            </section>

            {pillars.length > 0 && (
              <section>
                <h2>더한 기둥</h2>
                <p className="hint">평면도에 그려져 있지 않아 따로 더한 기둥입니다. 벽과 똑같이 천장까지 세워집니다.</p>
                <ul className="fixture-list">
                  {pillars.map((p, i) => (
                    <li key={i} className="pillar-row">
                      <span>기둥 {i + 1}{mmPerPx !== null && <span className="fine"> {fmt(p.w * mmPerPx)} × {fmt(p.h * mmPerPx)}mm</span>}</span>
                      <button type="button" onClick={() => setPillars((list) => list.filter((_, k) => k !== i))}>빼기</button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section>
              <h2>크기 맞추기</h2>
              {!selectedRoom && (
                <p className="hint">
                  {mmPerPx === null
                    ? '평면도에는 실제 크기가 없습니다. 평면도에서 방 하나를 누르고, 그 방의 가로나 세로 길이를 알려 주세요.'
                    : '다른 방을 눌러 치수를 확인하거나 다시 맞출 수 있습니다.'}
                </p>
              )}
              {selectedRoom && (
                <form onSubmit={applyScale}>
                  {mmPerPx !== null ? (
                    <p className="measure">
                      가로 {fmt(selectedRoom.w * mmPerPx)}mm × 세로 {fmt(selectedRoom.h * mmPerPx)}mm
                      <span className="fine"> · {(selectedRoom.area * mmPerPx * mmPerPx / 1e6).toFixed(1)}㎡</span>
                    </p>
                  ) : (
                    <p className="hint">점선 상자가 선택한 방의 가로·세로 범위입니다.</p>
                  )}
                  <div className="axis">
                    <label><input type="radio" name="axis" checked={axis === 'w'} onChange={() => setAxis('w')} /> 가로</label>
                    <label><input type="radio" name="axis" checked={axis === 'h'} onChange={() => setAxis('h')} /> 세로</label>
                  </div>
                  <div className="length">
                    <input
                      type="number" inputMode="numeric" min={300} max={30000} step={1}
                      placeholder="예: 3200" aria-label="선택한 방의 실제 길이(mm)"
                      value={lengthText} onChange={(e) => setLengthText(e.target.value)}
                    />
                    <span>mm</span>
                    <button type="submit" className="primary" disabled={!lengthValid}>크기 맞추기</button>
                  </div>
                  {lengthText !== '' && !lengthValid && <p className="error">300에서 30000 사이의 숫자를 넣어 주세요.</p>}
                </form>
              )}
            </section>

            <section>
              <h2>가구 배치</h2>
              {mmPerPx === null
                ? <p className="hint">방 크기를 맞추면 가구를 놓을 수 있습니다.</p>
                : (
                  <>
                    <p className="hint">문과 창, 방 크기를 확인했으면 가구를 놓아 보세요.{placed.length > 0 && ` 지금 ${placed.length}점이 놓여 있습니다.`}</p>
                    <button type="button" className="primary" onClick={() => setStep('place')}>가구 배치로 넘어가기</button>
                  </>
                )}
            </section>
          </aside>
        )}
      </main>
    </div>
  );
}

/** 숫자 칸(각도·높이). 지우고 다시 쓰는 동안에는 값을 건드리지 않고, 숫자가 되면 바로 반영한다. */
/** 무엇까지 잰 간격인지. 가구나 붙박이에 막혀 있으면 그 너머 벽까지의 거리도 덧붙인다. */
function gapText(g: Guide): string {
  const target = g.kind === 'wall' ? '벽' : g.kind === 'window' ? '창' : g.kind === 'door' ? '문' : g.name ?? '가구';
  const near = `${target}${g.mm < 20 ? '에 붙어 있음' : '까지'}`;
  return g.wallMm === undefined ? near : `${near} · 벽까지 ${fmt(g.wallMm)}mm`;
}

/** 간격(mm)을 적는 칸. 적는 동안에는 가구가 움직이지 않고, Enter를 누르거나 칸을 벗어나면 옮긴다. */
function GapInput({ value, label, onCommit }: { value: number; label: string; onCommit(value: number): void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const commit = () => {
    const n = Number(text);
    if (text.trim() !== '' && Number.isFinite(n) && n >= 0 && n !== value) onCommit(n);
    else setText(String(value));
  };
  return (
    <input
      inputMode="decimal" value={text} aria-label={label}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); commit(); }
        else if (e.key === 'Escape') setText(String(value));
      }}
    />
  );
}

function NumberInput({ value, label, onChange }: { value: number; label: string; onChange(value: number): void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  return (
    <input
      inputMode="decimal" value={text} aria-label={label}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== '' && Number.isFinite(n)) onChange(n);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}
