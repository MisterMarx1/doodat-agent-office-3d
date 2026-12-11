/**
 * Map live 3D station / POI activity into BanterGrounding for ambient speech.
 */
import type { BanterGrounding } from './ambient-banter.ts';

export interface AgentPresenceSample {
  /** Pool id (`pool-coder`) or engine key (`ollama:pool-coder`). */
  agentId: string;
  /** Walkable world position (optional). */
  x?: number;
  z?: number;
  /** POI / desk id if any (`pingpong-1`, `desk:3`). */
  stationId?: string | null;
  /** Crowd activity: type | play | mug | read | idle | … */
  activity?: string | null;
  /** Human place hint from client (optional). */
  place?: string | null;
}

const PLACE_BY_STATION: Record<string, { place: string; looking: string }> = {
  desk: { place: 'my desk', looking: 'the monitor glow' },
  pingpong: { place: 'the ping-pong corner', looking: 'the paddle rack' },
  cafe: { place: 'the cafe table', looking: 'the espresso machine' },
  lounge: { place: 'the lounge sofa', looking: 'the coffee table magazines' },
  beanbag: { place: 'by the beanbag', looking: 'the collab rug' },
  arcade: { place: 'the arcade glow', looking: 'the cabinet lights' },
  meeting: { place: 'the meeting glass', looking: 'the whiteboard leftovers' },
  clock: { place: 'near the wall clock', looking: 'the second hand' },
  'cos-rec': { place: 'the CoS rec room', looking: 'the standby board' },
  uplift: { place: 'the uplift room', looking: 'the gathering table' },
  founder: { place: "Matthew's desk", looking: 'the founder nameplate' },
  pair: { place: 'the pairing station', looking: 'the shared whiteboard' },
};

const ACTIVITY_PHRASE: Record<string, string> = {
  type: 'tapping a key rhythm',
  work: 'working the task',
  play: 'keeping score in my head',
  mug: 'warming my hands on a mug',
  drink: 'sipping something warm',
  read: 'leaning into a page',
  look: 'people-watching',
  relax: 'loosening my shoulders',
  arcade: 'eyeing a high score',
  idle: 'taking a quiet beat',
};

function normalizeAgentId(id: string): string {
  return id.startsWith('ollama:') ? id.slice('ollama:'.length) : id;
}

function stationFamily(stationId: string | null | undefined): string {
  if (!stationId) return 'desk';
  const s = stationId.toLowerCase();
  if (s.startsWith('desk') || s.includes('desk')) return 'desk';
  if (s.includes('pingpong') || s.includes('ping-pong')) return 'pingpong';
  if (s.includes('cafe') || s.includes('coffee')) return 'cafe';
  if (s.includes('lounge') || s.includes('sofa')) return 'lounge';
  if (s.includes('bean')) return 'beanbag';
  if (s.includes('arcade')) return 'arcade';
  if (s.includes('meeting')) return 'meeting';
  if (s.includes('clock')) return 'clock';
  if (s.includes('cos') || s.includes('rec')) return 'cos-rec';
  if (s.includes('uplift')) return 'uplift';
  if (s.includes('founder') || s.includes('matthew')) return 'founder';
  if (s.includes('pair')) return 'pair';
  return 'desk';
}

export function presenceToGrounding(sample: AgentPresenceSample): BanterGrounding {
  const family = stationFamily(sample.stationId);
  const meta = PLACE_BY_STATION[family] ?? PLACE_BY_STATION.desk!;
  const actKey = (sample.activity || 'idle').toLowerCase();
  const activity = ACTIVITY_PHRASE[actKey] ?? ACTIVITY_PHRASE.idle!;
  return {
    place: sample.place?.trim() || meta.place,
    activity,
    lookingAt: meta.looking,
    stationId: sample.stationId ?? family,
  };
}

/** In-memory presence store used by LocalAgentRunner.getBanterGrounding. */
export class PresenceStore {
  private byId = new Map<string, { grounding: BanterGrounding; at: number }>();
  private ttlMs: number;

  constructor(ttlMs = 12_000) {
    this.ttlMs = ttlMs;
  }

  upsert(samples: AgentPresenceSample[], now = Date.now()): void {
    for (const s of samples) {
      const id = normalizeAgentId(s.agentId);
      if (!id) continue;
      this.byId.set(id, { grounding: presenceToGrounding(s), at: now });
    }
  }

  get(agentId: string, now = Date.now()): BanterGrounding | null {
    const id = normalizeAgentId(agentId);
    const hit = this.byId.get(id);
    if (!hit) return null;
    if (now - hit.at > this.ttlMs) {
      this.byId.delete(id);
      return null;
    }
    return hit.grounding;
  }

  clear(): void {
    this.byId.clear();
  }
}
