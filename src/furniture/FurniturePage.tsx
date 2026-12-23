import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../api';
import {
  createFurniture, cutoutUrl, deleteFurniture, generateFurniture, photoUrl, updateFurniture,
} from './api';
import { FurnitureView } from './FurnitureView';
import { DIM_MAX, DIM_MIN, type Dims, type Furniture } from './types';

/** 이보다 큰 사진은 줄여서 올린다(누끼와 AI 판독에는 이 정도면 충분하다). */
const MAX_EDGE = 1600;

const SOURCE_LABEL = { stated_by_user: '입력한 크기', read_from_image: '사진에서 읽은 크기', estimated: '추정한 크기' } as const;

const fmt = (n: number) => n.toLocaleString('ko-KR');
const dimsText = (d: Dims) => `${fmt(d.width)} × ${fmt(d.depth)} × ${fmt(d.height)}mm`;
const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** 어떤 이미지든 PNG(base64)로 바꾼다. */
async function toPng(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/png').split(',')[1];
}

/** 크기 칸 세 개를 읽는다. 모두 비었으면 null(모름), 일부만 찼거나 범위를 벗어나면 'invalid'. */
function parseDims(w: string, d: string, h: string): Dims | null | 'invalid' {
  const texts = [w, d, h].map((t) => t.trim());
  if (texts.every((t) => t === '')) return null;
  const nums = texts.map(Number);
  if (texts.some((t) => t === '') || nums.some((n) => !Number.isFinite(n) || n < DIM_MIN || n > DIM_MAX)) return 'invalid';
  return { width: Math.round(nums[0]), depth: Math.round(nums[1]), height: Math.round(nums[2]) };
}

interface Props {
  active: boolean;
  /** 등록된 가구. 평면도 화면과 같이 쓰므로 위에서 받는다. null이면 불러오는 중이거나 불러오지 못한 것. */
  items: Furniture[] | null;
  setItems: React.Dispatch<React.SetStateAction<Furniture[] | null>>;
  loadError: string;
  onReload(): void;
}

export function FurniturePage({ active, items, setItems, loadError, onReload }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [generating, setGenerating] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const replace = useCallback((next: Furniture) => {
    setItems((list) => (list ?? []).map((it) => (it.id === next.id ? next : it)));
  }, [setItems]);

  const addPhoto = useCallback(async (file: File) => {
    setError('');
    setAdding(true);
    try {
      const item = await createFurniture(await toPng(file));
      setItems((list) => [item, ...(list ?? [])]);
      setSelectedId(item.id);
    } catch (e) {
      setError(message(e, '이 사진을 읽지 못했습니다. 다른 이미지로 다시 시도해 주세요.'));
    } finally {
      setAdding(false);
    }
  }, [setItems]);

  // 캡처를 복사해서 바로 붙여넣을 수 있게 한다(이 화면이 보일 때만).
  useEffect(() => {
    if (!active) return;
    const onPaste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (file) { e.preventDefault(); void addPhoto(file); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [active, addPhoto]);

  const generate = useCallback(async (id: string, dims: Dims | null, note: string) => {
    setError('');
    setGenerating((set) => new Set(set).add(id));
    try {
      replace(await generateFurniture(id, dims, note));
    } catch (e) {
      setError(message(e, '3D 모델을 만들지 못했습니다.'));
    } finally {
      setGenerating((set) => { const next = new Set(set); next.delete(id); return next; });
    }
  }, [replace]);

  const patch = useCallback(async (id: string, change: Parameters<typeof updateFurniture>[1]) => {
    setError('');
    try {
      replace(await updateFurniture(id, change));
      return true;
    } catch (e) {
      setError(message(e, '저장하지 못했습니다.'));
      return false;
    }
  }, [replace]);

  const remove = useCallback(async (id: string) => {
    setError('');
    try {
      await deleteFurniture(id);
      setItems((list) => {
        const rest = (list ?? []).filter((it) => it.id !== id);
        setSelectedId(rest[0]?.id ?? null);
        return rest;
      });
    } catch (e) {
      setError(message(e, '지우지 못했습니다.'));
    }
  }, [setItems]);

  const selected = useMemo(() => items?.find((it) => it.id === selectedId) ?? items?.[0] ?? null, [items, selectedId]);

  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); setDragging(true); },
    onDragLeave: () => setDragging(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
      if (file) void addPhoto(file);
    },
  };
  const picker = (
    <input
      ref={fileInput} type="file" accept="image/*" hidden
      onChange={(e) => { const f = e.target.files?.[0]; if (f) void addPhoto(f); e.target.value = ''; }}
    />
  );

  if (items === null) {
    return (
      <div className="landing">
        {loadError
          ? <div className="dropzone"><p className="error" role="alert">{loadError}</p><button type="button" onClick={onReload}>다시 불러오기</button></div>
          : <p className="hint">가구 목록을 불러오는 중입니다.</p>}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className={`landing${dragging ? ' dragging' : ''}`} {...dropHandlers}>
        {picker}
        <div className="dropzone">
          <h1>가구 등록</h1>
          <p className="pitch">가구 사진을 넣으면 배경을 지우고 3D 모델로 만듭니다.</p>
          <button type="button" className="primary" disabled={adding} onClick={() => fileInput.current?.click()}>
            {adding ? '배경을 지우는 중입니다' : '가구 사진 고르기'}
          </button>
          <p className="hint">이미지를 여기로 끌어다 놓거나, 캡처한 뒤 바로 붙여넣어도 됩니다.</p>
          <p className="hint">가구 하나가 또렷하게 보이는 사진이 좋습니다. 치수표가 함께 찍힌 캡처면 크기를 읽어 옵니다.</p>
          {error && <p className="error" role="alert">{error}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className={`furn${dragging ? ' dragging' : ''}`} {...dropHandlers}>
      {picker}
      <section className="pane furn-list">
        <div className="bar">
          <h2>가구 {items.length}점</h2>
          <span className="spacer" />
          <button type="button" className="primary" disabled={adding} onClick={() => fileInput.current?.click()}>
            {adding ? '배경 지우는 중' : '가구 추가'}
          </button>
        </div>
        <ul>
          {items.map((it) => (
            <li key={it.id}>
              <button type="button" className="furn-card" aria-pressed={it.id === selected?.id} onClick={() => setSelectedId(it.id)}>
                <img src={cutoutUrl(it.id)} alt="" />
                <span className="furn-card-text">
                  <b>{it.name}</b>
                  <span>{it.dims ? dimsText(it.dims) : '크기 미입력'}</span>
                  <span>{generating.has(it.id) ? '3D 만드는 중' : it.model ? (it.display === 'model' ? '3D 모델' : '누끼 사진으로 표시') : '누끼 사진'}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="legend"><span>사진을 끌어다 놓거나 붙여넣어도 추가됩니다.</span></div>
      </section>

      {selected ? (
        <Detail
          key={`${selected.id}|${selected.model?.generatedAt ?? ''}`}
          item={selected} busy={generating.has(selected.id)} error={error}
          onGenerate={generate} onPatch={patch} onRemove={remove}
        />
      ) : (
        <section className="pane"><div className="plan-wrap"><p className="hint">왼쪽에서 가구를 고르세요.</p></div></section>
      )}
    </div>
  );
}

interface DetailProps {
  item: Furniture;
  busy: boolean;
  error: string;
  onGenerate(id: string, dims: Dims | null, note: string): Promise<void>;
  onPatch(id: string, change: Parameters<typeof updateFurniture>[1]): Promise<boolean>;
  onRemove(id: string): Promise<void>;
}

function Detail({ item, busy, error, onGenerate, onPatch, onRemove }: DetailProps) {
  const [name, setName] = useState(item.name);
  const [w, setW] = useState(item.dims ? String(item.dims.width) : '');
  const [d, setD] = useState(item.dims ? String(item.dims.depth) : '');
  const [h, setH] = useState(item.dims ? String(item.dims.height) : '');
  const [note, setNote] = useState(item.note);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const dims = parseDims(w, d, h);
  const dimsOk = dims !== 'invalid' && !(dims === null && item.model);
  const dirty = name.trim() !== item.name || note.trim() !== item.note || JSON.stringify(dims) !== JSON.stringify(item.dims);
  const canSave = dirty && dimsOk && name.trim() !== '';
  const mode = item.model && item.display === 'model' ? 'model' : 'cutout';

  const save = () => (dims === 'invalid' ? Promise.resolve(false) : onPatch(item.id, { name: name.trim(), dims, note: note.trim() }));
  const make = async () => {
    if (dims === 'invalid') return;
    // 이름을 고쳤으면 먼저 저장한다(3D 변환은 크기와 메모를 함께 저장한다).
    if (name.trim() && name.trim() !== item.name && !(await onPatch(item.id, { name: name.trim() }))) return;
    await onGenerate(item.id, dims, note.trim());
  };

  return (
    <>
      <section className="pane">
        <div className="bar">
          <h2>{item.name}</h2>
          {!item.dims && <span className="badge">크기 미입력</span>}
          <span className="spacer" />
          <button type="button" aria-pressed={mode === 'model'} disabled={!item.model} onClick={() => void onPatch(item.id, { display: 'model' })}>3D 모델</button>
          <button type="button" aria-pressed={mode === 'cutout'} onClick={() => void onPatch(item.id, { display: 'cutout' })}>누끼 사진</button>
        </div>
        <FurnitureView item={item} mode={mode} cutoutUrl={cutoutUrl(item.id)} />
        <div className="legend">
          <span>끌면 돌아가고 휠로 확대합니다. 바닥 눈금 한 칸은 50cm, 빨간 화살표가 앞쪽입니다.</span>
          {mode === 'cutout' && item.dims && <span>파란 상자가 실제 크기이고, 사진은 대략 맞춘 것입니다.</span>}
        </div>
      </section>

      <aside className="side">
        <section>
          <h2>이름과 크기</h2>
          <form onSubmit={(e) => { e.preventDefault(); if (canSave) void save(); }}>
            <label className="field">
              <span>이름</span>
              <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="dims3">
              <label className="field"><span>가로</span><input inputMode="numeric" value={w} placeholder="mm" onChange={(e) => setW(e.target.value)} /></label>
              <label className="field"><span>깊이</span><input inputMode="numeric" value={d} placeholder="mm" onChange={(e) => setD(e.target.value)} /></label>
              <label className="field"><span>높이</span><input inputMode="numeric" value={h} placeholder="mm" onChange={(e) => setH(e.target.value)} /></label>
            </div>
            {dims === 'invalid' && <p className="error">가로·깊이·높이를 모두 {DIM_MIN}에서 {fmt(DIM_MAX)} 사이의 숫자(mm)로 넣어 주세요.</p>}
            {dims === null && item.model && <p className="error">3D 모델이 있는 가구는 크기를 비울 수 없습니다.</p>}
            {item.dimensionSource && !dirty && <p className="fine">{SOURCE_LABEL[item.dimensionSource]}입니다.{item.dimensionSource !== 'stated_by_user' && ' 맞는지 확인해 주세요.'}</p>}
            {!item.model && dims === null && <p className="hint">크기를 비워 두면 3D를 만들 때 사진의 치수표에서 읽고, 없으면 일반적인 크기로 추정합니다.</p>}
            <label className="field">
              <span>덧붙일 설명 (선택)</span>
              <input value={note} maxLength={200} placeholder="예: 좌석 높이 463mm, 벽에 길게 눕혀 등받이로 씀" onChange={(e) => setNote(e.target.value)} />
            </label>
            <button type="submit" disabled={!canSave}>저장</button>
            {item.model && dirty && dimsOk && dims !== null && JSON.stringify(dims) !== JSON.stringify(item.dims) && (
              <p className="hint">저장하면 지금 모델을 새 크기에 맞춰 늘립니다. 비율이 많이 달라지면 3D를 다시 만드는 편이 좋습니다.</p>
            )}
          </form>
        </section>

        <section>
          <h2>3D 변환</h2>
          {busy && <p className="status">AI가 사진을 보고 3D 모델을 만들고 있습니다. 30초에서 1분쯤 걸립니다.</p>}
          {!busy && item.model && (
            <>
              <p className="status">{item.model.category} · 부품 {item.model.parts.length}개{item.model.repaired && ' · 떠 있는 부품을 한 번 고침'}</p>
              <p className="fine">{item.model.notes}</p>
              <p className="fine">{item.model.aiModel} · 토큰 {fmt(item.model.tokens)}개</p>
            </>
          )}
          {!busy && !item.model && <p className="hint">지금은 누끼 사진으로 보여 주고 있습니다. 3D 모델을 만들면 어느 방향에서든 볼 수 있습니다.</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <button type="button" className={item.model ? undefined : 'primary'} disabled={busy || dims === 'invalid'} onClick={() => void make()}>
            {busy ? '만드는 중' : item.model ? '3D 다시 만들기' : '3D 만들기'}
          </button>
        </section>

        <section>
          <h2>넣은 사진</h2>
          <img className="photo" src={photoUrl(item.id)} alt={`${item.name} 원본 사진`} />
        </section>

        <section>
          {confirmDelete ? (
            <>
              <p className="status">이 가구를 지울까요? 사진과 3D 모델이 함께 지워지고 되돌릴 수 없습니다.</p>
              <div className="row">
                <button type="button" className="danger" onClick={() => void onRemove(item.id)}>지우기</button>
                <button type="button" onClick={() => setConfirmDelete(false)}>취소</button>
              </div>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>이 가구 지우기</button>
          )}
        </section>
      </aside>
    </>
  );
}
