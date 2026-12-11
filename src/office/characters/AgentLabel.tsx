import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { AgentSnapshot, AgentState } from '../../../shared/protocol.ts';
import { useT } from '../../i18n/index.ts';
import { useOfficeStore } from '../../state/store.ts';
import type { AgentSim } from './crowd.ts';
import { useLabelLayout, type LabelEntry } from './labelLayout.ts';
import { useLabelPortal } from './labelPortal.ts';

const STATE_TEXT: Record<AgentState, string> = {
  available: 'text-state-available',
  working: 'text-state-working',
  waiting: 'text-state-waiting',
  done: 'text-state-done',
  error: 'text-state-error',
  disconnected: 'text-state-disconnected',
  unknown: 'text-state-unknown',
};

const STATE_DOT: Record<AgentState, string> = {
  available: 'bg-state-available',
  working: 'bg-state-working',
  waiting: 'bg-state-waiting',
  done: 'bg-state-done',
  error: 'bg-state-error',
  disconnected: 'bg-state-disconnected',
  unknown: 'bg-state-unknown',
};

/** States that need the user's attention keep their text even in the compact tag. */
const LOUD_STATES: ReadonlySet<AgentState> = new Set(['waiting', 'error']);

const _v = new THREE.Vector3();

interface Props {
  agent: AgentSnapshot;
  sim: AgentSim<AgentSnapshot>;
  selected: boolean;
  hovered: boolean;
  /**
   * When true, labels stay visible; otherwise fade in on hover/select (or loud states).
   * Independent of speech-bubble visibility (`settings.showSpeechBubbles`).
   */
  alwaysShow?: boolean;
  /** Anchor height above the floor (character root space). */
  y: number;
}

interface LabelContentProps {
  agent: AgentSnapshot;
  name: string;
  stateText: string;
  showState: boolean;
  showTool: boolean;
  selected: boolean;
  hovered: boolean;
  innerRef: (node: HTMLDivElement | null) => void;
}

function LabelContent({ agent, name, stateText, showState, showTool, selected, hovered, innerRef }: LabelContentProps) {
  return (
    <div style={{ transform: 'translate(-50%, -100%)' }}>
      <div ref={innerRef} style={{ transformOrigin: '50% 100%' }} className="flex flex-col items-center">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            useOfficeStore.getState().select(agent.key);
          }}
          onPointerEnter={() => useOfficeStore.getState().hover(agent.key)}
          onPointerLeave={() => {
            const st = useOfficeStore.getState();
            if (st.hoveredKey === agent.key) st.hover(null);
          }}
          className={`pointer-events-auto flex cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded-full border bg-ink-900/85 px-2.5 py-1 font-sans text-[11px] leading-none text-ink-100 shadow-lg shadow-black/40 backdrop-blur-sm transition-colors ${
            selected ? 'border-brand/80 ring-1 ring-brand/40' : hovered ? 'border-white/30' : 'border-white/10'
          }`}
          aria-label={`${name} — ${stateText}`}
        >
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: agent.color, boxShadow: `0 0 6px ${agent.color}` }} />
          <span className="font-medium">{name}</span>
          {showState ? (
            <span className={`font-medium ${STATE_TEXT[agent.state]}`}>· {stateText}</span>
          ) : (
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATE_DOT[agent.state]}`} title={stateText} />
          )}
          {showTool && <span className="max-w-30 truncate font-mono text-[10px] text-ink-300">{agent.currentTool}</span>}
        </button>
        <span className="-mt-px h-1.5 w-px bg-white/25" />
      </div>
    </div>
  );
}

/**
 * Floating HTML name tag above a character.
 * Renders into the shared label portal (not drei <Html>) so every agent — including the
 * first-mounted Coder — gets a real DOM node. Layout stacking still runs via LabelLayout.
 */
export function AgentLabel({ agent, sim, selected, hovered, alwaysShow = false, y }: Props) {
  const t = useT();
  const layout = useLabelLayout();
  const labelPortal = useLabelPortal();
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const anchor = useRef<THREE.Group>(null);
  const shell = useRef<HTMLDivElement | null>(null);
  const root = useRef<Root | null>(null);
  const inner = useRef<HTMLDivElement | null>(null);
  const entry = useRef<LabelEntry | null>(null);
  const dirty = useRef(true);
  const [shellGen, setShellGen] = useState(0);

  const expanded = selected || hovered;
  const labelVisible = alwaysShow || expanded || LOUD_STATES.has(agent.state);
  const showState = expanded || LOUD_STATES.has(agent.state) || alwaysShow;
  const showTool = expanded && agent.state === 'working' && !!agent.currentTool;
  const rawTitle = agent.name || agent.role || agent.shortId || agent.key;
  const name = rawTitle.length > 22 ? `${rawTitle.slice(0, 21)}…` : rawTitle;
  const stateText = t(`state.${agent.state}`);
  const host = labelPortal?.portal.current ?? null;
  const portalEpoch = labelPortal?.epoch ?? 0;

  useLayoutEffect(() => {
    if (!host) return;
    const el = document.createElement('div');
    el.style.position = 'absolute';
    el.style.top = '0';
    el.style.left = '0';
    el.style.transformOrigin = '0 0';
    el.style.pointerEvents = 'none';
    el.style.zIndex = expanded ? '35' : '25';
    host.appendChild(el);
    shell.current = el;
    root.current = createRoot(el);
    setShellGen((n) => n + 1);
    return () => {
      if (entry.current && layout) layout.unregister(entry.current);
      entry.current = null;
      root.current?.unmount();
      root.current = null;
      el.remove();
      shell.current = null;
      inner.current = null;
    };
    // intentionally not depending on expanded — z-index updates below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, portalEpoch, agent.key, layout]);

  useEffect(() => {
    const r = root.current;
    if (!r || shellGen === 0) return;
    dirty.current = true;
    r.render(
      <LabelContent
        agent={agent}
        name={name}
        stateText={stateText}
        showState={showState}
        showTool={showTool}
        selected={selected}
        hovered={hovered}
        innerRef={(node) => {
          inner.current = node;
        }}
      />,
    );
  }, [shellGen, agent, name, stateText, showState, showTool, selected, hovered]);

  useEffect(() => {
    if (shell.current) {
      shell.current.style.zIndex = expanded ? '35' : '25';
      shell.current.style.transition = 'opacity 180ms ease';
    }
  }, [expanded]);

  useFrame(() => {
    const a = anchor.current;
    const el = shell.current;
    if (!a || !el) return;
    // Mounted only when needed; still skip projection when momentarily hidden.
    if (!labelVisible) {
      el.style.opacity = '0';
      el.style.pointerEvents = 'none';
      return;
    }

    a.updateWorldMatrix(true, false);
    _v.setFromMatrixPosition(a.matrixWorld).project(camera);
    const sx = (_v.x * 0.5 + 0.5) * size.width;
    const sy = (-_v.y * 0.5 + 0.5) * size.height;
    const behind = _v.z >= 1;
    el.style.transform = `translate3d(${sx}px,${sy}px,0)`;
    el.style.display = behind ? 'none' : 'block';
    const baseOp = sim.fade * (sim.state === 'disconnected' || sim.leaving ? 1.3 : 1);
    el.style.opacity = behind || !labelVisible ? '0' : String(Math.min(1, baseOp));
    el.style.pointerEvents = labelVisible && !behind ? 'auto' : 'none';

    const node = inner.current;
    if (!node || !layout) return;
    if (!entry.current) {
      entry.current = layout.register({
        key: agent.key,
        anchor: a,
        el: node,
        w: node.offsetWidth,
        h: node.offsetHeight,
        opacity: () => (labelVisible ? sim.fade * (sim.state === 'disconnected' || sim.leaving ? 1.3 : 1) : 0),
      });
      dirty.current = false;
    } else if (dirty.current) {
      entry.current.w = node.offsetWidth;
      entry.current.h = node.offsetHeight;
      dirty.current = false;
    }
  });

  return <group ref={anchor} position={[0, y, 0]} frustumCulled={false} />;
}
