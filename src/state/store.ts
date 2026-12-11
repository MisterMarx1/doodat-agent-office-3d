/**
 * Global UI store (zustand). Single contract between:
 *  - data sources (src/data/*): write agents/activity/connection
 *  - the 3D office (src/office/*): reads agents, settings, selection, camera commands
 *  - the app shell (src/app/*): reads everything, dispatches UI actions
 */
import { create } from 'zustand';
import type { ActivityEntry, AgentSnapshot, OfficeSnapshot, ProviderId } from '../../shared/protocol.ts';
import { diffQuantizeAgentPositions } from './agentPositions.ts';
import type { SessionWhisper } from './whispers.ts';
export type { SessionWhisper } from './whispers.ts';
export {
  agentKeyFromPoolId,
  hasUnreadWhispers,
  poolIdsForAgentKey,
  unreadWhisperKeys,
  whisperInvolvesAgent,
  whispersForAgent,
} from './whispers.ts';

export type DataMode = 'live' | 'demo';
export type ConnectionStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'offline';
export type Quality = 'low' | 'medium' | 'high';
export type Locale = 'en' | 'pt-BR';

export interface ConnectionInfo {
  mode: DataMode;
  status: ConnectionStatus;
  /** Epoch ms of the last message received from the data source. */
  lastMessageAt?: number;
  /** Epoch ms of the next reconnect attempt (live mode). */
  nextRetryAt?: number;
  attempts: number;
  serverVersion?: string;
  providers: ProviderId[];
}

export interface Settings {
  quality: Quality;
  animations: boolean;
  /** Global animation speed multiplier (0.5 .. 2). */
  animationSpeed: number;
  /**
   * Always show name labels above characters.
   * When false (default), labels only fade in on hover/select (or loud states).
   * Independent of speech bubbles.
   */
  showLabels: boolean;
  /**
   * Show 3D speech bubbles above speaking characters.
   * Independent of name labels — default on.
   */
  showSpeechBubbles: boolean;
  autoRotate: boolean;
  locale: Locale;
  sidebarOpen: boolean;
}

export interface Filters {
  project: string | null;
  session: string | null;
}

export type CameraCommandType =
  | 'reset'
  | 'zoomIn'
  | 'zoomOut'
  | 'rotateLeft'
  | 'rotateRight'
  | 'panLeft'
  | 'panRight'
  | 'panUp'
  | 'panDown'
  /** Smoothly frame one agent (requires `key`) without enabling follow mode. */
  | 'focus';

export interface CameraCommand {
  type: CameraCommandType;
  /** Target agent key (only for 'focus'). */
  key?: string;
  /** Increments on every command so identical consecutive commands still trigger. */
  nonce: number;
}

export interface SpeechBubble {
  face: string;
  text: string;
  color: string;
  /** Per-message emote chosen by the speaker — floats above the 3D character. */
  emote?: string;
  /** Relay attribution (e.g. "Grok Build") when author did not type directly. */
  viaLabel?: string;
  /** Self-aside (talking to themselves while using an object). */
  aside?: boolean;
  until: number;
}

export interface OfficeStore {
  connection: ConnectionInfo;
  agents: Record<string, AgentSnapshot>;
  activity: ActivityEntry[];
  selectedKey: string | null;
  followKey: string | null;
  hoveredKey: string | null;
  filters: Filters;
  settings: Settings;
  cameraCommand: CameraCommand | null;
  /** Locked agent sandbox path (null = none / dodat mode). Drives chalkboard subtitle. */
  workspacePath: string | null;
  /** `dodat` = live LED TV; `repo` = chalkboard. */
  workMode: 'repo' | 'dodat';
  /** Ephemeral 3D speech bubbles keyed by agent.key. */
  speechByKey: Record<string, SpeechBubble>;
  /**
   * Hot-standby Chief of Staff closet state (primary + 3 numbered-cap standbys).
   * teleportT: 0 = asleep in closet, 1 = at primary desk.
   */
  cosStandby: {
    phase: 'steady' | 'failing' | 'promoting' | 'active_standby' | 'recovering';
    activeId: string;
    teleportT: Record<string, number>;
    /**
     * Closet + failover mode. `protected` = runProtected wraps CoS triage;
     * `visual` = seat teleport / phase only (legacy).
     */
    mode?: 'visual' | 'protected' | 'failover';
  } | null;
  /** Unified CoS pending board (ethics rulings + watch alerts). */
  cosPendingOpen: boolean;

  /** Matthew's player ghost (translucent click-to-walk). */
  ghost: { x: number; z: number; yaw: number; moving: boolean };
  /** Current walk target (null when idle). */
  ghostTarget: { x: number; z: number } | null;
  /** Remaining ghost path waypoints (world xz) for 3D + mini-map dashed route. */
  ghostPath: Array<{ x: number; z: number }>;
  /** RuneScape-style click spark (world xz + timestamp). */
  ghostClickSpark: { x: number; z: number; at: number } | null;
  /** Live agent world positions + station for mini-map / presence sync. */
  agentPositions: Record<
    string,
    { x: number; z: number; name: string; activity?: string; stationId?: string | null; place?: string | null }
  >;
  /** WoW mini-map: lock north-up vs rotate with camera. */
  minimapNorthLock: boolean;
  /** Pending ghost-sighting reactions for banter / speech (agentKey → until). */
  ghostSightings: Array<{ agentKey: string; agentName: string; at: number }>;
  /** Uplift room session (Watch Officer critical gathering). */
  upliftRoom: { active: boolean } | null;

  /**
   * Session whisper log (from GET /api/local-agent/whispers).
   * Drives 3D head badges + the right-side agent whisper panel.
   */
  whispers: SessionWhisper[];
  /** Epoch ms when Matthew last opened the whisper panel for that agent key. */
  whisperSeenAtByKey: Record<string, number>;

  // data source actions
  setConnection: (patch: Partial<ConnectionInfo>) => void;
  applySnapshot: (snapshot: OfficeSnapshot) => void;
  upsertAgent: (agent: AgentSnapshot) => void;
  removeAgent: (key: string) => void;
  pushActivity: (entry: ActivityEntry) => void;
  clearAll: () => void;
  setWorkspacePath: (path: string | null) => void;
  setWorkMode: (mode: 'repo' | 'dodat') => void;
  pushSpeech: (agentKey: string, bubble: Omit<SpeechBubble, 'until'> & { ttlMs?: number }) => void;
  /** Drop expired speech bubbles (`until < now`). */
  pruneSpeech: (now?: number) => void;
  setCosStandby: (patch: Partial<NonNullable<OfficeStore['cosStandby']>> | null) => void;
  setCosPendingOpen: (open: boolean) => void;
  setGhost: (pose: Partial<OfficeStore['ghost']>) => void;
  setGhostTarget: (target: { x: number; z: number } | null) => void;
  setGhostPath: (points: Array<{ x: number; z: number }>) => void;
  setGhostClickSpark: (spark: { x: number; z: number; at: number } | null) => void;
  setAgentPositions: (
    positions: Record<
      string,
      { x: number; z: number; name: string; activity?: string; stationId?: string | null; place?: string | null }
    >,
  ) => void;
  setMinimapNorthLock: (locked: boolean) => void;
  noteGhostNearAgent: (agentKey: string, agentName: string) => void;
  consumeGhostSightings: () => OfficeStore['ghostSightings'];

  // UI actions
  select: (key: string | null) => void;
  follow: (key: string | null) => void;
  hover: (key: string | null) => void;
  setFilters: (patch: Partial<Filters>) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  camera: (type: CameraCommandType) => void;
  /** Frame an agent once with the camera (no follow). */
  focus: (key: string) => void;
  /** Replace the session whisper list (poll / bridge). */
  setWhispers: (whispers: SessionWhisper[]) => void;
  /** Clear unread badge for an agent when their whisper panel is opened. */
  markWhispersSeen: (agentKey: string) => void;
}

const MAX_ACTIVITY = 300;
const SETTINGS_KEY = 'agent-office-3d:settings:v1';

function detectLocale(): Locale {
  try {
    const lang = (navigator.languages?.[0] ?? navigator.language ?? 'en').toLowerCase();
    return lang.startsWith('pt') ? 'pt-BR' : 'en';
  } catch {
    return 'en';
  }
}

function defaultQuality(): Quality {
  try {
    const coarse = window.matchMedia?.('(pointer: coarse)').matches;
    return coarse ? 'low' : 'high';
  } catch {
    return 'medium';
  }
}

export const DEFAULT_SETTINGS: Settings = {
  quality: 'high',
  animations: true,
  animationSpeed: 1,
  /** When true, name labels always show; when false (default), labels fade in on hover/select. */
  showLabels: false,
  showSpeechBubbles: true,
  autoRotate: false,
  locale: 'en',
  /** Start collapsed so the canvas owns the first viewport. */
  sidebarOpen: false,
};

function loadSettings(): Settings {
  const base: Settings = { ...DEFAULT_SETTINGS, quality: defaultQuality(), locale: detectLocale() };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return base;
    return sanitizeSettings(JSON.parse(raw), base);
  } catch {
    return base;
  }
}

const QUALITIES: readonly Quality[] = ['low', 'medium', 'high'];
const LOCALES: readonly Locale[] = ['en', 'pt-BR'];

/** Accept only well-typed values from storage; anything else falls back to the defaults. */
export function sanitizeSettings(raw: unknown, base: Settings): Settings {
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const speed = typeof r.animationSpeed === 'number' && Number.isFinite(r.animationSpeed) ? Math.min(2, Math.max(0.5, r.animationSpeed)) : base.animationSpeed;
  return {
    quality: QUALITIES.includes(r.quality as Quality) ? (r.quality as Quality) : base.quality,
    animations: bool(r.animations, base.animations),
    animationSpeed: speed,
    showLabels: bool(r.showLabels, base.showLabels),
    showSpeechBubbles: bool(r.showSpeechBubbles, base.showSpeechBubbles),
    autoRotate: bool(r.autoRotate, base.autoRotate),
    locale: LOCALES.includes(r.locale as Locale) ? (r.locale as Locale) : base.locale,
    sidebarOpen: bool(r.sidebarOpen, base.sidebarOpen),
  };
}

function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // storage unavailable (private mode) — ignore
  }
}

export const useOfficeStore = create<OfficeStore>()((set, get) => ({
  connection: { mode: 'demo', status: 'idle', attempts: 0, providers: [] },
  agents: {},
  activity: [],
  selectedKey: null,
  followKey: null,
  hoveredKey: null,
  filters: { project: null, session: null },
  settings: typeof window === 'undefined' ? DEFAULT_SETTINGS : loadSettings(),
  cameraCommand: null,
  workspacePath: null,
  workMode: 'repo',
  speechByKey: {},
  cosStandby: {
    phase: 'steady',
    activeId: 'pool-cos',
    teleportT: { 'cos-standby-0': 0, 'cos-standby-1': 0, 'cos-standby-2': 0 },
    mode: 'protected',
  },
  cosPendingOpen: false,
  // Door spawn — walkable vestibule (not inside desks).
  ghost: { x: -12.0, z: -1.6, yaw: Math.PI / 2, moving: false },
  ghostTarget: null,
  ghostPath: [],
  ghostClickSpark: null,
  agentPositions: {},
  minimapNorthLock: true,
  ghostSightings: [],
  upliftRoom: { active: false },
  whispers: [],
  whisperSeenAtByKey: {},

  setConnection: (patch) => set((s) => ({ connection: { ...s.connection, ...patch } })),

  applySnapshot: (snapshot) =>
    set(() => {
      const agents: Record<string, AgentSnapshot> = {};
      for (const a of snapshot.agents) agents[a.key] = a;
      const { selectedKey, followKey } = get();
      return {
        agents,
        activity: snapshot.activity.slice(0, MAX_ACTIVITY),
        selectedKey: selectedKey && agents[selectedKey] ? selectedKey : null,
        followKey: followKey && agents[followKey] ? followKey : null,
      };
    }),

  upsertAgent: (agent) => set((s) => ({ agents: { ...s.agents, [agent.key]: agent } })),

  removeAgent: (key) =>
    set((s) => {
      if (!s.agents[key]) return {};
      const agents = { ...s.agents };
      delete agents[key];
      return {
        agents,
        selectedKey: s.selectedKey === key ? null : s.selectedKey,
        followKey: s.followKey === key ? null : s.followKey,
        hoveredKey: s.hoveredKey === key ? null : s.hoveredKey,
      };
    }),

  pushActivity: (entry) =>
    set((s) => {
      if (s.activity.length && s.activity[0].id === entry.id) return {};
      const activity = [entry, ...s.activity];
      if (activity.length > MAX_ACTIVITY) activity.length = MAX_ACTIVITY;
      return { activity };
    }),

  // Filters refer to projects/sessions of the previous source, so they are reset too.
  clearAll: () =>
    set({
      agents: {},
      activity: [],
      selectedKey: null,
      followKey: null,
      hoveredKey: null,
      filters: { project: null, session: null },
      speechByKey: {},
      whispers: [],
      whisperSeenAtByKey: {},
    }),

  setWorkspacePath: (path) =>
    set((s) => {
      const next = path?.trim() ? path.trim() : null;
      return s.workspacePath === next ? s : { workspacePath: next };
    }),
  setWorkMode: (mode) => set((s) => (s.workMode === mode ? s : { workMode: mode })),

  setCosStandby: (patch) =>
    set((s) => {
      if (patch === null) return { cosStandby: null };
      const base = s.cosStandby ?? {
        phase: 'steady' as const,
        activeId: 'pool-cos',
        teleportT: {},
        mode: 'protected' as const,
      };
      return {
        cosStandby: {
          ...base,
          ...patch,
          teleportT: { ...base.teleportT, ...(patch.teleportT ?? {}) },
          mode: patch.mode ?? base.mode ?? 'protected',
        },
      };
    }),
  setCosPendingOpen: (open) => set((s) => (s.cosPendingOpen === open ? s : { cosPendingOpen: open })),

  setGhost: (pose) =>
    set((s) => {
      const next = { ...s.ghost, ...pose };
      if (
        next.x === s.ghost.x &&
        next.z === s.ghost.z &&
        next.yaw === s.ghost.yaw &&
        next.moving === s.ghost.moving
      ) {
        return s;
      }
      return { ghost: next };
    }),
  setGhostTarget: (target) => set({ ghostTarget: target }),
  setGhostPath: (points) =>
    set((s) => {
      if (s.ghostPath.length === points.length && s.ghostPath.every((p, i) => p.x === points[i]!.x && p.z === points[i]!.z)) {
        return s;
      }
      return { ghostPath: points };
    }),
  setGhostClickSpark: (spark) => set({ ghostClickSpark: spark }),
  setAgentPositions: (positions) =>
    set((s) => {
      const next = diffQuantizeAgentPositions(s.agentPositions, positions);
      if (next === s.agentPositions) return s;
      return { agentPositions: next };
    }),
  setMinimapNorthLock: (locked) => set({ minimapNorthLock: locked }),
  noteGhostNearAgent: (agentKey, agentName) =>
    set((s) => {
      if (s.ghostSightings.some((g) => g.agentKey === agentKey && Date.now() - g.at < 10_000)) return s;
      return {
        ghostSightings: [...s.ghostSightings.slice(-20), { agentKey, agentName, at: Date.now() }],
      };
    }),
  consumeGhostSightings: () => {
    const list = get().ghostSightings;
    if (list.length) set({ ghostSightings: [] });
    return list;
  },

  pushSpeech: (agentKey, bubble) =>
    set((s) => {
      const text = bubble.text.slice(0, 160);
      const until = Date.now() + (bubble.ttlMs ?? 8_000);
      const emote = bubble.emote;
      const viaLabel = bubble.viaLabel;
      const aside = bubble.aside === true;
      const prev = s.speechByKey[agentKey];
      if (
        prev &&
        prev.face === bubble.face &&
        prev.text === text &&
        prev.color === bubble.color &&
        prev.emote === emote &&
        prev.viaLabel === viaLabel &&
        Boolean(prev.aside) === aside &&
        prev.until >= until - 500
      ) {
        return s;
      }
      return {
        speechByKey: {
          ...s.speechByKey,
          [agentKey]: {
            face: bubble.face,
            text,
            color: bubble.color,
            emote,
            viaLabel,
            ...(aside ? { aside: true as const } : {}),
            until,
          },
        },
      };
    }),

  pruneSpeech: (now = Date.now()) =>
    set((s) => {
      const keys = Object.keys(s.speechByKey);
      if (keys.length === 0) return s;
      let changed = false;
      const next: Record<string, SpeechBubble> = {};
      for (const k of keys) {
        const b = s.speechByKey[k]!;
        if (b.until >= now) next[k] = b;
        else changed = true;
      }
      return changed ? { speechByKey: next } : s;
    }),

  select: (key) => set({ selectedKey: key }),
  follow: (key) => set({ followKey: key }),
  hover: (key) => set({ hoveredKey: key }),
  setFilters: (patch) => set((s) => ({ filters: { ...s.filters, ...patch } })),
  updateSettings: (patch) =>
    set((s) => {
      const settings = { ...s.settings, ...patch };
      saveSettings(settings);
      return { settings };
    }),
  camera: (type) => set((s) => ({ cameraCommand: { type, nonce: (s.cameraCommand?.nonce ?? 0) + 1 } })),
  focus: (key) => set((s) => ({ cameraCommand: { type: 'focus', key, nonce: (s.cameraCommand?.nonce ?? 0) + 1 } })),
  setWhispers: (whispers) =>
    set((s) => {
      if (
        s.whispers.length === whispers.length &&
        s.whispers.every((w, i) => w.id === whispers[i]?.id && w.ts === whispers[i]?.ts)
      ) {
        return s;
      }
      return { whispers };
    }),
  markWhispersSeen: (agentKey) =>
    set((s) => {
      const now = Date.now();
      if ((s.whisperSeenAtByKey[agentKey] ?? 0) >= now - 250) return s;
      return { whisperSeenAtByKey: { ...s.whisperSeenAtByKey, [agentKey]: now } };
    }),
}));

/** True when an agent passes the current project/session filters. */
export function matchesFilters(agent: AgentSnapshot, filters: Filters): boolean {
  if (filters.project && agent.projectName !== filters.project) return false;
  if (filters.session && agent.sessionId !== filters.session) return false;
  return true;
}
