/**
 * Quantize / diff agentPositions so ~5 Hz crowd writes do not thrash React subscribers.
 */

export const AGENT_POSITION_QUANTUM_M = 0.05;

export type AgentPosition = {
  x: number;
  z: number;
  name: string;
  activity?: string;
  stationId?: string | null;
  place?: string | null;
};

export type AgentPositionMap = Record<string, AgentPosition>;

function quantize(n: number, quantum: number): number {
  return Math.round(n / quantum) * quantum;
}

function metaEqual(a: AgentPosition, b: AgentPosition): boolean {
  return (
    a.name === b.name &&
    (a.activity ?? '') === (b.activity ?? '') &&
    (a.stationId ?? null) === (b.stationId ?? null) &&
    (a.place ?? null) === (b.place ?? null)
  );
}

/**
 * Returns previous map reference when nothing meaningful changed; otherwise a
 * new map with coordinates snapped to `quantum` meters.
 */
export function diffQuantizeAgentPositions(
  prev: AgentPositionMap,
  next: AgentPositionMap,
  quantum = AGENT_POSITION_QUANTUM_M,
): AgentPositionMap {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) {
    return snapMap(next, quantum);
  }

  let changed = false;
  const out: AgentPositionMap = {};
  for (const key of nextKeys) {
    const n = next[key]!;
    const p = prev[key];
    const qx = quantize(n.x, quantum);
    const qz = quantize(n.z, quantum);
    if (!p) {
      changed = true;
      out[key] = { ...n, x: qx, z: qz };
      continue;
    }
    const samePos = p.x === qx && p.z === qz;
    const sameMeta = metaEqual(p, n);
    if (samePos && sameMeta) {
      out[key] = p;
      continue;
    }
    changed = true;
    out[key] = { ...n, x: qx, z: qz };
  }

  // Detect removed keys (already covered by length check) and key renames.
  for (const key of prevKeys) {
    if (!(key in next)) {
      changed = true;
      break;
    }
  }

  return changed ? out : prev;
}

function snapMap(next: AgentPositionMap, quantum: number): AgentPositionMap {
  const out: AgentPositionMap = {};
  for (const [key, n] of Object.entries(next)) {
    out[key] = { ...n, x: quantize(n.x, quantum), z: quantize(n.z, quantum) };
  }
  return out;
}
