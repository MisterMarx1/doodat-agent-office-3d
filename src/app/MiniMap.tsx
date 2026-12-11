/**
 * WoW-style mini-map — office layout (walls / rooms / furniture) + path + dots.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  BACK_WALL,
  COS_REC_ROOM,
  FLOOR,
  FOUNDER_ROOM,
  LEFT_WALL,
  MEETING_ROOM,
  OBSTACLES,
  UPLIFT_ROOM,
} from '../office/layout.ts';
import type { AgentPositionMap } from '../state/agentPositions.ts';
import { useOfficeStore } from '../state/store.ts';
import { useT } from '../i18n/index.ts';
import { cx } from './ui.tsx';

const MAP_SIZE = 148;
/** Cap agent-dot re-renders (~2 Hz) even if the store updates at 5 Hz. */
const AGENT_DOT_THROTTLE_MS = 500;

function roomRect(r: { minX: number; maxX: number; minZ: number; maxZ: number }) {
  return { minX: r.minX, maxX: r.maxX, minZ: r.minZ, maxZ: r.maxZ };
}

/** Throttled agentPositions — avoids full MiniMap re-render at crowd write rate. */
function useThrottledAgentPositions(intervalMs = AGENT_DOT_THROTTLE_MS): AgentPositionMap {
  const [positions, setPositions] = useState<AgentPositionMap>(
    () => useOfficeStore.getState().agentPositions,
  );

  useEffect(() => {
    let last = 0;
    let timer: number | null = null;
    const flush = () => {
      timer = null;
      last = Date.now();
      setPositions(useOfficeStore.getState().agentPositions);
    };
    const unsub = useOfficeStore.subscribe((s, prev) => {
      if (s.agentPositions === prev.agentPositions) return;
      const now = Date.now();
      const wait = intervalMs - (now - last);
      if (wait <= 0) {
        if (timer != null) {
          window.clearTimeout(timer);
          timer = null;
        }
        flush();
        return;
      }
      if (timer == null) timer = window.setTimeout(flush, wait);
    });
    return () => {
      unsub();
      if (timer != null) window.clearTimeout(timer);
    };
  }, [intervalMs]);

  return positions;
}

export function MiniMap({ className }: { className?: string }) {
  const t = useT();
  const ghost = useOfficeStore((s) => s.ghost);
  const ghostPath = useOfficeStore((s) => s.ghostPath);
  const ghostClickSpark = useOfficeStore((s) => s.ghostClickSpark);
  const positions = useThrottledAgentPositions();
  const northLock = useOfficeStore((s) => s.minimapNorthLock);
  const setNorthLock = useOfficeStore((s) => s.setMinimapNorthLock);

  const w = FLOOR.maxX - FLOOR.minX;
  const d = FLOOR.maxZ - FLOOR.minZ;

  const project = useMemo(() => {
    return (x: number, z: number) => ({
      x: ((x - FLOOR.minX) / w) * MAP_SIZE,
      y: ((z - FLOOR.minZ) / d) * MAP_SIZE,
    });
  }, [w, d]);

  const layout = useMemo(() => {
    const rectSvg = (r: { minX: number; maxX: number; minZ: number; maxZ: number }, fill: string, stroke?: string) => {
      const a = project(r.minX, r.minZ);
      const b = project(r.maxX, r.maxZ);
      return {
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        width: Math.abs(b.x - a.x),
        height: Math.abs(b.y - a.y),
        fill,
        stroke: stroke ?? 'transparent',
      };
    };
    const furniture = OBSTACLES.map((o) => rectSvg(o, 'rgba(90,110,90,0.55)', 'rgba(140,160,140,0.35)'));
    const rooms = [
      rectSvg(MEETING_ROOM, 'rgba(60,80,100,0.35)', 'rgba(120,150,180,0.5)'),
      rectSvg(roomRect(FOUNDER_ROOM.room), 'rgba(100,90,50,0.3)', 'rgba(200,180,80,0.45)'),
      rectSvg(roomRect(COS_REC_ROOM.room), 'rgba(70,100,70,0.3)', 'rgba(120,180,120,0.4)'),
      rectSvg(roomRect(UPLIFT_ROOM.room), 'rgba(80,110,90,0.28)', 'rgba(140,200,150,0.4)'),
    ];
    // Wall polylines (back + left of main floor).
    const backA = project(BACK_WALL.from, BACK_WALL.z);
    const backB = project(BACK_WALL.to, BACK_WALL.z);
    const leftA = project(LEFT_WALL.x, LEFT_WALL.from);
    const leftB = project(LEFT_WALL.x, LEFT_WALL.to);
    return {
      furniture,
      rooms,
      walls: [
        { x1: backA.x, y1: backA.y, x2: backB.x, y2: backB.y },
        { x1: leftA.x, y1: leftA.y, x2: leftB.x, y2: leftB.y },
      ],
    };
  }, [project]);

  const pathD = useMemo(() => {
    if (ghostPath.length < 2) return '';
    return ghostPath
      .map((p, i) => {
        const q = project(p.x, p.z);
        return `${i === 0 ? 'M' : 'L'}${q.x.toFixed(1)} ${q.y.toFixed(1)}`;
      })
      .join(' ');
  }, [ghostPath, project]);

  const ghostPx = project(ghost.x, ghost.z);
  const agents = Object.entries(positions);
  const mapRotate = northLock ? undefined : `rotate(${((-ghost.yaw * 180) / Math.PI).toFixed(1)}deg)`;
  const sparkAlive = ghostClickSpark && Date.now() - ghostClickSpark.at < 900;
  const sparkPx = sparkAlive && ghostClickSpark ? project(ghostClickSpark.x, ghostClickSpark.z) : null;

  return (
    <aside
      className={cx(
        'pointer-events-auto absolute top-12 right-3 z-20 rounded-lg border border-ink-700 bg-ink-950/90 p-2 shadow-xl backdrop-blur-sm',
        className,
      )}
      aria-label={t('app.minimap.label')}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] tracking-wide text-ink-300 uppercase">{t('app.minimap.title')}</span>
        <button
          type="button"
          onClick={() => setNorthLock(!northLock)}
          className={cx(
            'rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase hover:border-ink-500',
            northLock ? 'border-ink-500 text-ink-100' : 'border-ink-700 text-ink-400',
          )}
          aria-pressed={northLock}
          title={northLock ? t('app.minimap.unlockNorth') : t('app.minimap.lockNorth')}
        >
          {northLock ? 'N' : 'Free'}
        </button>
      </div>
      <div
        className="relative overflow-hidden rounded border border-ink-800"
        style={{
          width: MAP_SIZE,
          height: MAP_SIZE,
          background: '#141914',
          transform: mapRotate,
        }}
      >
        <svg width={MAP_SIZE} height={MAP_SIZE} className="absolute inset-0" aria-hidden="true">
          {/* Floor */}
          <rect x={0} y={0} width={MAP_SIZE} height={MAP_SIZE} fill="#1e281e" />
          {/* Rooms behind / wings */}
          {layout.rooms.map((r, i) => (
            <rect
              key={`room-${i}`}
              x={r.x}
              y={r.y}
              width={r.width}
              height={r.height}
              fill={r.fill}
              stroke={r.stroke}
              strokeWidth={0.6}
            />
          ))}
          {/* Furniture footprints */}
          {layout.furniture.map((r, i) => (
            <rect
              key={`furn-${i}`}
              x={r.x}
              y={r.y}
              width={Math.max(1, r.width)}
              height={Math.max(1, r.height)}
              fill={r.fill}
              stroke={r.stroke}
              strokeWidth={0.4}
            />
          ))}
          {/* Main walls */}
          {layout.walls.map((w, i) => (
            <line
              key={`wall-${i}`}
              x1={w.x1}
              y1={w.y1}
              x2={w.x2}
              y2={w.y2}
              stroke="#8a9a88"
              strokeWidth={2}
              strokeLinecap="square"
            />
          ))}
          {/* Ghost walk path */}
          {pathD ? (
            <path
              d={pathD}
              fill="none"
              stroke="#e8c547"
              strokeWidth={1.4}
              strokeDasharray="4 3"
              strokeLinecap="round"
              opacity={0.9}
            >
              <animate attributeName="stroke-dashoffset" from="24" to="0" dur="0.8s" repeatCount="indefinite" />
            </path>
          ) : null}
          {/* Click spark */}
          {sparkPx ? (
            <circle cx={sparkPx.x} cy={sparkPx.y} r={5} fill="none" stroke="#f5e6a3" strokeWidth={1.2} opacity={0.85}>
              <animate attributeName="r" from="2" to="8" dur="0.7s" fill="freeze" />
              <animate attributeName="opacity" from="1" to="0" dur="0.7s" fill="freeze" />
            </circle>
          ) : null}
        </svg>
        {agents.map(([key, a]) => {
          const p = project(a.x, a.z);
          return (
            <span
              key={key}
              title={a.name}
              className="absolute rounded-full bg-sky-300"
              style={{
                left: p.x,
                top: p.y,
                width: 5,
                height: 5,
                transform: 'translate(-50%, -50%)',
                opacity: 0.9,
              }}
            />
          );
        })}
        <span
          title="Matthew ghost"
          className="absolute rounded-full border border-amber-200 bg-amber-400"
          style={{
            left: ghostPx.x,
            top: ghostPx.y,
            width: 9,
            height: 9,
            transform: 'translate(-50%, -50%)',
            boxShadow: '0 0 8px rgba(232,197,71,0.7)',
          }}
        />
      </div>
      <p className="mt-1 font-mono text-[9px] text-ink-500">{t('app.minimap.hint')}</p>
    </aside>
  );
}
