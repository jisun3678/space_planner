import type { Analysis, Candidate, Resolved, Room } from '../recognize/core.js';

interface Props {
  imageUrl: string;
  analysis: Analysis;
  resolved: Resolved;
  selectedRoom: Room | undefined;
  showWalls: boolean;
  onSelectRoom(point: { x: number; y: number }): void;
  onCycle(candidate: Candidate): void;
}

const NEXT_LABEL = { door: '창', window: '없음', passage: '문', none: '문' } as const;
const TYPE_LABEL = { door: '문', window: '창', passage: '없음', none: '없음' } as const;

/** 평면도 위에 인식 결과를 겹쳐 보여 준다. 방을 누르면 선택, 구간을 누르면 종류가 바뀐다. */
export function Plan2D({ imageUrl, analysis, resolved, selectedRoom, showWalls, onSelectRoom, onCycle }: Props) {
  const { width, height } = analysis;
  const hair = Math.max(2, width / 400);

  return (
    <svg className="plan2d" viewBox={`0 0 ${width} ${height}`} role="group" aria-label="평면도와 인식 결과">
      <image href={imageUrl} width={width} height={height} />

      {resolved.rooms.map((room) => {
        const selected = room === selectedRoom;
        return (
          <g key={room.id} className={selected ? 'room selected' : 'room'}>
            {room.rects.map((r, i) => (
              <rect
                key={i} x={r.x} y={r.y} width={r.w} height={r.h}
                onClick={() => onSelectRoom({ x: r.x + r.w / 2, y: r.y + r.h / 2 })}
              />
            ))}
          </g>
        );
      })}
      {selectedRoom && (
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
    </svg>
  );
}
