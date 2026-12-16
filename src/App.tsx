import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analyze, type Analysis, type Candidate, type OpeningType } from './recognize/core.js';
import { buildSheets } from './recognize/sheet';
import { ApiError, classify, hasApiKey } from './api';
import { Plan2D } from './view/Plan2D';
import { Scene3D } from './view/Scene3D';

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

type Labels = Record<number, OpeningType>;

const CYCLE: Record<OpeningType, OpeningType> = { door: 'window', window: 'passage', passage: 'door', none: 'door' };

export function App() {
  const [source, setSource] = useState<Source | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [judge, setJudge] = useState<Judge | null>(null);
  const [aiLabels, setAiLabels] = useState<Labels>({});
  const [edits, setEdits] = useState<Labels>({});
  const [picked, setPicked] = useState<{ x: number; y: number } | null>(null);
  const [mmPerPx, setMmPerPx] = useState<number | null>(null);
  const [axis, setAxis] = useState<'w' | 'h'>('w');
  const [lengthText, setLengthText] = useState('');
  const [showWalls, setShowWalls] = useState(true);
  const [view, setView] = useState<'angle' | 'top'>('angle');
  const [viewNonce, setViewNonce] = useState(0);
  const [dragging, setDragging] = useState(false);
  const run = useRef(0); // 평면도를 바꾸면 이전 평면도의 AI 응답은 버린다.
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

  const openFile = useCallback(async (file: File) => {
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
      const next: Source = { name: file.name, url: URL.createObjectURL(blob), canvas, analysis };
      setSource((prev) => { if (prev) URL.revokeObjectURL(prev.url); return next; });
      setAiLabels({});
      setEdits({});
      setPicked(null);
      setMmPerPx(null);
      setLengthText('');
      void judgeWithAi(next, token);
    } catch (e) {
      if (run.current !== token) return;
      const detail = e instanceof Error ? e.message : '';
      setError(`이 이미지에서 벽을 읽지 못했습니다. 벽이 단색으로 칠해진 평면도 캡처인지 확인해 주세요.${detail ? ` (${detail})` : ''}`);
    } finally {
      if (run.current === token) setBusy(false);
    }
  }, [judgeWithAi]);

  // 캡처를 복사해서 바로 붙여넣을 수 있게 한다.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (file) { e.preventDefault(); void openFile(file); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [openFile]);

  const labels = useMemo(() => ({ ...aiLabels, ...edits }), [aiLabels, edits]);
  const resolved = useMemo(() => source?.analysis.resolve(labels) ?? null, [source, labels]);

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

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
    if (file) void openFile(file);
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
      onChange={(e) => { const f = e.target.files?.[0]; if (f) void openFile(f); e.target.value = ''; }}
    />
  );

  if (!source || !resolved) {
    return (
      <div className={`landing${dragging ? ' dragging' : ''}`} {...dropHandlers}>
        {picker}
        <div className="dropzone">
          <h1>공간 배치</h1>
          <p className="pitch">평면도 캡처를 넣으면 벽과 문, 창을 찾아 3D로 세웁니다.</p>
          <button type="button" className="primary" disabled={busy} onClick={() => fileInput.current?.click()}>
            {busy ? '평면도를 읽는 중입니다' : '평면도 이미지 고르기'}
          </button>
          <p className="hint">이미지를 여기로 끌어다 놓거나, 캡처한 뒤 바로 붙여넣어도 됩니다.</p>
          <p className="hint">벽이 단색으로 칠해진 평면도가 잘 읽힙니다. 선과 치수만 있는 건축 도면은 아직 읽지 못합니다.</p>
          {error && <p className="error" role="alert">{error}</p>}
        </div>
      </div>
    );
  }

  const doors = resolved.openings.filter((o) => o.type === 'door').length;
  const windows = resolved.openings.length - doors;
  const fmt = (mm: number) => Math.round(mm).toLocaleString('ko-KR');

  return (
    <div className={`app${dragging ? ' dragging' : ''}`} {...dropHandlers}>
      {picker}
      <header className="topbar">
        <h1>공간 배치</h1>
        <span className="filename">{source.name}</span>
        <span className="spacer" />
        {error && <span className="error" role="alert">{error}</span>}
        <button type="button" disabled={busy} onClick={() => fileInput.current?.click()}>
          {busy ? '읽는 중' : '다른 평면도 열기'}
        </button>
      </header>

      <main className="workspace">
        <section className="pane">
          <div className="bar">
            <h2>인식 결과</h2>
            <span className="spacer" />
            <label><input type="checkbox" checked={showWalls} onChange={(e) => setShowWalls(e.target.checked)} /> 벽 표시</label>
          </div>
          <div className="plan-wrap">
            <Plan2D
              imageUrl={source.url} analysis={source.analysis} resolved={resolved}
              selectedRoom={selectedRoom} showWalls={showWalls}
              onSelectRoom={setPicked} onCycle={cycle}
            />
          </div>
          <div className="legend">
            <span><i className="sw wall" />벽</span>
            <span><i className="sw door" />문</span>
            <span><i className="sw window" />창</span>
            <span><i className="sw open" />없음</span>
          </div>
        </section>

        <section className="pane">
          <div className="bar">
            <h2>3D</h2>
            {mmPerPx === null && <span className="badge">크기 미확정</span>}
            <span className="spacer" />
            <button type="button" aria-pressed={view === 'angle'} onClick={() => { setView('angle'); setViewNonce((n) => n + 1); }}>비스듬히 보기</button>
            <button type="button" aria-pressed={view === 'top'} onClick={() => { setView('top'); setViewNonce((n) => n + 1); }}>위에서 보기</button>
          </div>
          <Scene3D
            imageUrl={source.url} analysis={source.analysis} resolved={resolved}
            mmPerPx={scale} view={view} viewNonce={viewNonce}
          />
          <div className="legend"><span>끌면 돌아가고, 휠로 확대하고, 오른쪽 버튼으로 끌면 옮겨집니다.</span></div>
        </section>

        <aside className="side">
          <section>
            <h2>문과 창</h2>
            <p className="count">문 {doors}곳 · 창 {windows}곳 · 방 {resolved.rooms.length}개</p>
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
        </aside>
      </main>
    </div>
  );
}
