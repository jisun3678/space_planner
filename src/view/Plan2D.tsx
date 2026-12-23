import { useEffect, useRef, useState } from 'react';
import type { Analysis, Candidate, Resolved, Room } from '../recognize/core.js';
import { corners, toPlan, type Eye, type Guide } from '../placement/geometry';
import type { Fixture } from '../fixtures/types';
import type { PlacedView } from './Scene3D';

interface Props {
  imageUrl: string;
  analysis: Analysis;
  resolved: Resolved;
  selectedRoom: Room | undefined;
  showWalls: boolean;
  /** check: 인식 결과를 고치는 단계, place: 가구를 놓는 단계 */
  mode: 'check' | 'place';
  /** 배치 단계지만 가구를 잠가 둔 상태(들어가 보기). 가구를 눌러도 잡히지 않고 그 자리로 걸어간다. */
  locked: boolean;
  fixtures: Fixture[];
  placed: PlacedView[];
  selectedPlacement: string | null;
  /** 고른 가구의 네 면에서 가장 가까운 것까지의 거리 */
  guides: Guide[];
  /** 사람 시점으로 보는 중이면 서 있는 자리와 방향 */
  eye: Eye | null;
  /** 사람 표시의 반지름(평면도 픽셀) */
  eyeRadius: number;
  /** 사람을 그 자리에 세운다 */
  onStand(x: number, y: number): void;
  /** 붙박이를 장애물에서 빼거나 다시 넣는다(인식 단계에서만) */
  onToggleFixture(index: number): void;
  onSelectRoom(point: { x: number; y: number }): void;
  onCycle(candidate: Candidate): void;
  onSelectPlacement(id: string | null): void;
  onMovePlacement(id: string, x: number, y: number): void;
  /** 배치 단계에서 평면도에 초점이 있을 때의 키(고른 가구 옮기기·돌리기·빼기). 3D 화면과 같은 처리를 받는다. */
  onKeyDown?(e: React.KeyboardEvent): void;
}

const NEXT_LABEL = { door: '창', window: '없음', passage: '문', none: '문' } as const;
const TYPE_LABEL = { door: '문', window: '창', passage: '없음', none: '없음' } as const;
const STATE_LABEL = { ok: '', warn: ' (문 앞 주의)', collide: ' (겹침)' } as const;

/**
 * 평면도 위에 인식 결과와 가구 자리를 겹쳐 보여 준다.
 * 인식 단계에서는 방을 누르면 선택, 구간을 누르면 종류가 바뀐다. 배치 단계에서는 가구를 눌러 고르고 끌어서 옮긴다.
 */
export function Plan2D(props: Props) {
  const {
    imageUrl, analysis, resolved, selectedRoom, showWalls, mode, locked, fixtures, placed, selectedPlacement, guides, eye, eyeRadius,
    onStand, onToggleFixture, onSelectRoom, onCycle, onSelectPlacement, onMovePlacement, onKeyDown,
  } = props;
  const { width, height } = analysis;
  const hair = Math.max(2, width / 400);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const walking = useRef(false); // 사람 표시를 끌고 있는지

  // 화면의 1픽셀이 평면도 몇 픽셀인지. 거리 숫자를 평면도 크기와 상관없이 같은 크기로 적는 데 쓴다.
  const [unit, setUnit] = useState(Math.max(1, width / 500));
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const measure = () => { const m = svg.getScreenCTM(); if (m && m.a > 0) setUnit(1 / m.a); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(svg);
    return () => watch.disconnect();
  }, [width, height]);

  /** 화면 좌표를 평면도 픽셀 좌표로 */
  const toImage = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current!;
    const m = svg.getScreenCTM();
    if (!m) return null;
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  };

  const placing = mode === 'place';
  const movable = placing && !locked;

  return (
    <svg
      ref={svgRef} className={`plan2d ${mode}${eye ? ' standing' : ''}`} viewBox={`0 0 ${width} ${height}`} role="group" aria-label="평면도와 인식 결과"
      onKeyDown={placing ? onKeyDown : undefined}
      onPointerDown={placing ? (e) => { if (e.target === e.currentTarget || (e.target as Element).tagName === 'image') onSelectPlacement(null); } : undefined}
    >
      <image href={imageUrl} width={width} height={height} />

      {resolved.rooms.map((room) => {
        const selected = room === selectedRoom;
        return (
          <g key={room.id} className={selected ? 'room selected' : 'room'}>
            {room.rects.map((r, i) => (
              <rect
                key={i} x={r.x} y={r.y} width={r.w} height={r.h}
                onClick={placing
                  // 배치 단계에서 사람 시점으로 보는 중이면, 방을 누른 자리에 가서 선다.
                  ? (eye ? (e) => { const p = toImage(e); if (p) onStand(p.x, p.y); } : undefined)
                  : () => onSelectRoom({ x: r.x + r.w / 2, y: r.y + r.h / 2 })}
              />
            ))}
          </g>
        );
      })}
      {selectedRoom && !placing && (
        <rect
          className="room-bounds" x={selectedRoom.x} y={selectedRoom.y} width={selectedRoom.w} height={selectedRoom.h}
          strokeWidth={hair} strokeDasharray={`${hair * 4} ${hair * 3}`}
        />
      )}

      {showWalls && analysis.walls.map((w, i) => (
        <rect key={i} className="wall" x={w.x} y={w.y} width={w.w} height={w.h} />
      ))}

      {resolved.candidates.map((c) => {
        const solid = c.type === 'door' || c.type === 'window';
        if (placing) {
          // 배치 단계에서는 문과 창만 보여 주고 누를 수 없게 한다.
          return solid ? <rect key={c.index} className={`gap ${c.type} still`} x={c.x} y={c.y} width={c.w} height={c.h} /> : null;
        }
        return (
          <rect
            key={c.index}
            className={`gap ${solid ? c.type : 'open'}`}
            x={c.x} y={c.y} width={c.w} height={c.h}
            strokeWidth={hair} strokeDasharray={solid ? undefined : `${hair * 2} ${hair * 2}`}
            role="button" tabIndex={0}
            aria-label={`구간 ${c.index}: ${TYPE_LABEL[c.type]}. 누르면 ${NEXT_LABEL[c.type]}(으)로 바뀝니다.`}
            onClick={() => onCycle(c)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onCycle(c); } }}
          >
            <title>{`${TYPE_LABEL[c.type]} → 누르면 ${NEXT_LABEL[c.type]}`}</title>
          </rect>
        );
      })}

      {fixtures.map((f, i) => {
        if (placing) {
          // 배치 단계에서는 장애물로 켜 둔 붙박이만 보여 준다.
          return f.active ? <rect key={i} className="fixture on still" x={f.x} y={f.y} width={f.w} height={f.h} strokeWidth={hair} /> : null;
        }
        const label = `${f.name}${f.sure ? '' : ' (추측)'}: ${f.active ? '장애물' : '무시'}. 누르면 ${f.active ? '무시' : '장애물'}(으)로 바뀝니다.`;
        return (
          <rect
            key={i} className={`fixture ${f.active ? 'on' : 'off'}`}
            x={f.x} y={f.y} width={f.w} height={f.h}
            strokeWidth={hair} strokeDasharray={f.active ? undefined : `${hair * 2} ${hair * 2}`}
            role="button" tabIndex={0} aria-label={label}
            onClick={() => onToggleFixture(i)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggleFixture(i); } }}
          >
            <title>{label}</title>
          </rect>
        );
      })}

      {/* 높이 띄운 것(다른 가구 위에 올린 것)을 나중에 그려야 위에 보이고 잡힌다. */}
      {[...placed].sort((a, b) => (a.placement.lift ?? 0) - (b.placement.lift ?? 0)).map(({ placement, furniture, footprint: f, state }) => {
        const selected = placement.id === selectedPlacement;
        const front = [toPlan(f, -f.hw * 0.5, f.hd), toPlan(f, f.hw * 0.5, f.hd)];
        return (
          <g
            key={placement.id}
            className={`placed ${state}${selected ? ' selected' : ''}${movable ? '' : ' still'}`}
            role={movable ? 'button' : undefined} tabIndex={movable ? 0 : undefined}
            aria-label={movable ? `${furniture.name}${STATE_LABEL[state]}` : undefined}
            onPointerDown={movable ? (e) => {
              const p = toImage(e);
              if (!p) return;
              e.stopPropagation();
              onSelectPlacement(placement.id);
              drag.current = { id: placement.id, dx: placement.x - p.x, dy: placement.y - p.y };
              e.currentTarget.setPointerCapture(e.pointerId);
            } : undefined}
            onPointerMove={movable ? (e) => {
              const d = drag.current, p = d && toImage(e);
              if (d && p && d.id === placement.id) onMovePlacement(d.id, p.x + d.dx, p.y + d.dy);
            } : undefined}
            onPointerUp={movable ? () => { drag.current = null; } : undefined}
            onPointerCancel={movable ? () => { drag.current = null; } : undefined}
            onFocus={movable ? () => onSelectPlacement(placement.id) : undefined}
          >
            <polygon points={corners(f).map((p) => p.join(',')).join(' ')} strokeWidth={hair * (selected ? 1.5 : 1)} />
            {/* 굵은 변이 가구의 앞쪽 */}
            <line className="front" x1={front[0][0]} y1={front[0][1]} x2={front[1][0]} y2={front[1][1]} strokeWidth={hair * 2.5} />
            <title>{`${furniture.name}${STATE_LABEL[state]}`}</title>
          </g>
        );
      })}

      {placing && guides.map((g) => {
        if (g.mm < 20) return null; // 붙어 있는 면은 표시하지 않는다.
        const text = `${g.mm.toLocaleString('ko-KR')}mm`;
        const size = 12 * unit, w = size * (text.length * 0.6 + 0.9), h = size * 1.55;
        const mx = (g.from[0] + g.to[0]) / 2, my = (g.from[1] + g.to[1]) / 2;
        return (
          <g key={g.side} className="guide">
            <line x1={g.from[0]} y1={g.from[1]} x2={g.to[0]} y2={g.to[1]} strokeWidth={1.5 * unit} />
            <rect x={mx - w / 2} y={my - h / 2} width={w} height={h} rx={h / 4} strokeWidth={unit} />
            <text x={mx} y={my} fontSize={size} textAnchor="middle" dominantBaseline="central">{text}</text>
          </g>
        );
      })}

      {eye && (() => {
        // 서 있는 자리(동그라미)와 보고 있는 방향(부채꼴). 동그라미를 끌면 자리를 옮긴다.
        const reach = eyeRadius * 4.5, half = (38 * Math.PI) / 180;
        const sx = reach * Math.sin(half), sy = reach * Math.cos(half);
        return (
          <g
            className="eye" transform={`translate(${eye.x} ${eye.y}) rotate(${eye.yaw})`}
            onPointerDown={(e) => { e.stopPropagation(); walking.current = true; e.currentTarget.setPointerCapture(e.pointerId); }}
            onPointerMove={(e) => { const p = walking.current && toImage(e); if (p) onStand(p.x, p.y); }}
            onPointerUp={() => { walking.current = false; }}
            onPointerCancel={() => { walking.current = false; }}
          >
            <path className="cone" d={`M0 0 L${-sx} ${sy} A${reach} ${reach} 0 0 0 ${sx} ${sy} Z`} />
            <circle r={eyeRadius} strokeWidth={hair} />
            <title>서 있는 자리. 끌어서 옮깁니다.</title>
          </g>
        );
      })()}
    </svg>
  );
}
