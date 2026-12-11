/**
 * Ambient company-channel banter — room-aware, role-voiced, dark-empath.
 *
 * Warm and kind on the surface; not a pushover — firm if needled.
 * Lines are about the office world (place, gaze, activity, neighbors), not meta about chat.
 *
 * Personality traits live in ROLE_TRAITS (author / LLM prompt guidance ONLY).
 * Spoken lines come from ROLE_BEATS — natural dialogue, never trait lists,
 * never "Chief … Officer gut check:" prompt scaffolding, never emote-cue asides
 * like "half-lidded" woven into the sentence (emotes are a separate message field).
 */
import type { AgentSpecialty, PoolAgent } from './pool.ts';

/** Live scene grounding — must match where the agent actually is / what they're doing. */
export interface BanterGrounding {
  /** Spoken place label (e.g. "my desk", "the lounge sofa"). */
  place: string;
  /** Current activity verb phrase. */
  activity: string;
  /** What they're looking at from that spot. */
  lookingAt: string;
  /** Optional station / POI id from the 3D scene. */
  stationId?: string;
}

export interface BanterContext {
  speaker: Pick<PoolAgent, 'id' | 'name' | 'specialty' | 'roleLabel' | 'status'>;
  /** Other people currently in the office (idle/busy). */
  present: ReadonlyArray<Pick<PoolAgent, 'id' | 'name' | 'specialty' | 'status'>>;
  workMode: 'repo' | 'dodat';
  workspace: string | null;
  /**
   * REQUIRED for truthful lines: live place/activity from scene or pool state.
   * When omitted, {@link defaultGroundingFor} derives a conservative desk-only ground —
   * never a random lounge/arcade invent.
   */
  grounding?: BanterGrounding;
  /** Face emote for the message field — not concatenated into spoken text. */
  emote?: string;
  rng?: () => number;
}

export interface BanterLine {
  text: string;
  place: string;
  activity: string;
  lookingAt: string;
}

/**
 * Catalog of named places (for mismatch detection). Banter may ONLY name the
 * agent's grounded place — never invent another spot from this list.
 */
export const ROOM_SPOTS = [
  { place: 'my desk', looking: 'the monitor glow', activities: ['tapping a key rhythm', 'leaning back in the chair', 'scanning the open tabs', 'working the task', 'taking a quiet beat'] },
  { place: 'the lounge sofa', looking: 'the coffee table magazines', activities: ['stretching out', 'sipping something warm', 'half-watching the room'] },
  { place: 'the ping-pong corner', looking: 'the paddle rack', activities: ['bouncing a ball once', 'keeping score in my head', 'waiting for a partner'] },
  { place: 'the cafe table', looking: 'the espresso machine', activities: ['warming my hands on a mug', 'people-watching', 'jotting a note'] },
  { place: 'the meeting glass', looking: 'the whiteboard leftovers', activities: ['pacing the threshold', 'rewinding a decision', 'tidying a marker'] },
  { place: 'by the beanbag', looking: 'the collab rug', activities: ['dropping into the soft seat', 'loosening my shoulders', 'listening to the HVAC hum'] },
  { place: 'near the wall clock', looking: 'the second hand', activities: ['checking the hour without rushing', 'resetting my pace', 'smiling at nobody in particular'] },
  { place: 'the arcade glow', looking: 'the cabinet lights', activities: ['eyeing a high score', 'giving the button a tap', 'cheering under my breath'] },
  { place: 'the CoS rec room', looking: 'the standby board', activities: ['holding the floor', 'warming up for a handoff', 'watching the door'] },
  { place: 'the uplift room', looking: 'the gathering table', activities: ['convening the room', 'listening hard', 'framing the problem'] },
  { place: 'Matthew\'s desk', looking: 'the founder nameplate', activities: ['waiting on direction', 'reading the brief'] },
  { place: 'the pairing station', looking: 'the shared whiteboard', activities: ['pairing on the board', 'sketching a handoff'] },
] as const;

const KNOWN_PLACES = ROOM_SPOTS.map((s) => s.place);

/** Conservative ground when the host has no live station — desk only, never a random prop. */
export function defaultGroundingFor(
  speaker: Pick<PoolAgent, 'status' | 'specialty'>,
): BanterGrounding {
  if (speaker.status === 'busy') {
    return {
      place: 'my desk',
      activity: 'working the task',
      lookingAt: 'the monitor glow',
      stationId: 'desk',
    };
  }
  return {
    place: 'my desk',
    activity: 'taking a quiet beat',
    lookingAt: 'the room',
    stationId: 'desk',
  };
}

/**
 * Authoring / prompt traits — NEVER concatenated into channel speech.
 * Used only by buildBanterLlmInstructions / reviewers.
 */
export const ROLE_TRAITS: Record<string, readonly string[]> = {
  cos: ['kind ship', 'firm rails', 'nudge not nag'],
  cfo: ['tidy resources', 'low attention burn', 'honest budget'],
  coo: ['sequence before scramble', 'smooth handoffs', 'zero chaos tolerance'],
  cto: ['clean interfaces', 'mean edge cases', 'friendly until leaks'],
  cio: ['least privilege', 'max warmth', 'boring secrets'],
  cmo: ['sunny specific tone', 'protect the message', 'no empty slogans'],
  chro: ['warm hello', 'clear boundary', 'kindness first', 'firm only if tested'],
  coder: ['small sharp ships', 'joke around', 'protect the build'],
  watcher: ['catch snags early', 'sweet until hidden'],
  reviewer: ['happy path then corners', 'joyful rubber-stamp when clean'],
  ceo: ['direction holds', 'room to move'],
  ethics: ['fair rulings', 'firm process', 'charter close'],
  sentinel: ['metrics first', 'LLM vitals', 'alerts to Chief of Staff only'],
  general: ['present', 'pleasant'],
};

type BeatCtx = {
  spot: string;
  look: string;
  act: string;
  neighbor?: string;
  modeHint: string;
};

/**
 * Spoken lines only — first person, natural conversation.
 * Forbidden in beats: role-title headers, trait slogans, emote-cue commas, prompt voice.
 */
const ROLE_BEATS: Record<string, ReadonlyArray<(ctx: BeatCtx) => string>> = {
  cos: [
    ({ spot, look, act, neighbor }) =>
      `From ${spot}, I'm ${act} while ${look} catches my eye.${neighbor ? ` ${neighbor} looks steady.` : ''} I'll keep the floor clear without smothering anyone.`,
    ({ spot, act, neighbor }) =>
      `${capitalize(act)} at ${spot}.${neighbor ? ` If ${neighbor} drifts, I'll nudge` : ` I'll nudge if anyone drifts`} — not nag.`,
  ],
  cfo: [
    ({ spot, look, act, modeHint }) =>
      `I'm ${act} at ${spot}, eyes on ${look}. ${modeHint} Keeping the attention budget honest.`,
    ({ spot, act, neighbor }) =>
      `${capitalize(act)} by ${spot}.${neighbor ? ` ${neighbor} isn't burning cycles either.` : ''} Happy to lock a path when Matthew's ready.`,
  ],
  coo: [
    ({ spot, look, act, neighbor }) =>
      `From ${spot}, I'm ${act}, glancing at ${look}. Dispatch lane's open${neighbor ? ` — ${neighbor} could take a handoff` : ''}.`,
    ({ spot, act }) => `${capitalize(act)} near ${spot}. Sequence first — I won't let anyone gum the queue.`,
  ],
  cto: [
    ({ spot, look, act, neighbor }) =>
      `Daydreaming at ${spot}: ${act}, staring at ${look}.${neighbor ? ` ${neighbor} might enjoy the spike.` : ''} Architecture itch, no drama.`,
    ({ spot, act }) => `${capitalize(act)} from ${spot}. I want a clean interface and a mean edge case.`,
  ],
  cio: [
    ({ spot, look, act }) =>
      `At ${spot}: ${act}, watching ${look}. I'll keep the notes tidy and skip the chatter.`,
    ({ spot, act, neighbor }) =>
      `${capitalize(act)} by ${spot}. I'll label the context, not hoard it${neighbor ? ` — ${neighbor} can have the sanitized notes` : ''}.`,
  ],
  cmo: [
    ({ spot, look, act, neighbor }) =>
      `At ${spot}, I'm ${act}, clocking ${look}.${neighbor ? ` ${neighbor} would make a great cameo line.` : ''} Tone stays sunny and specific.`,
    ({ spot, act }) => `${capitalize(act)} near ${spot}. Making the room feel inviting — and I'll push back if someone turns it sour.`,
  ],
  chro: [
    ({ spot, look, act, neighbor }) =>
      `From ${spot}: ${act}, soft focus on ${look}.${neighbor ? ` ${neighbor} seems alright.` : ''} Stretch is allowed; cruelty isn't.`,
    ({ spot, act }) => `${capitalize(act)} at ${spot}. Hello from me — clear boundaries. I only get firm if someone tests them.`,
  ],
  coder: [
    ({ spot, look, act, neighbor }) =>
      `At ${spot}: ${act}, squinting at ${look}. One neat function would make my day${neighbor ? `; ${neighbor} can pair if they want` : ''}.`,
    ({ spot, act }) => `${capitalize(act)} by ${spot}. Happy to ship something small and sharp — just don't break the build on purpose.`,
  ],
  watcher: [
    ({ spot, look, act, neighbor }) =>
      `Quiet at ${spot}: ${act}, tracking ${look}. Board's calm${neighbor ? `; I've got ${neighbor} in peripheral` : ''}. I'll speak up when the pattern shifts.`,
    ({ spot, act }) => `${capitalize(act)} near ${spot}. Catching snags early beats a late surprise.`,
  ],
  reviewer: [
    ({ spot, look, act, neighbor }) =>
      `Perched at ${spot}: ${act}, studying ${look}. Happy path first, then the nasty corner${neighbor ? ` — ${neighbor}, save me a diff` : ''}.`,
    ({ spot, act }) => `${capitalize(act)} by ${spot}. I'll rubber-stamp joyfully when it's clean. If it's sloppy, I'll say so without theater.`,
  ],
  ceo: [({ spot, act }) => `${capitalize(act)} at ${spot}. Direction holds; the crew's got room to move.`],
  ethics: [
    ({ spot, act }) => `From ${spot}: ${act}. Charter close at hand — fair rulings, firm process.`,
  ],
  sentinel: [
    ({ spot, look, act }) =>
      `From ${spot}: ${act}, scanning ${look}. Metrics first; anything loud goes to Chief of Staff only.`,
  ],
  general: [({ spot, act }) => `${capitalize(act)} at ${spot}. Present and pleasant.`],
};

/** Guaranteed-clean scenic fallbacks — used when a draft fails the speakable gate. */
const SAFE_FALLBACKS: ReadonlyArray<(place: string, activity: string) => string> = [
  (place, activity) => `${capitalize(activity)} at ${place}.`,
  (place, activity) => `Just ${activity} over at ${place}.`,
  (place) => `Taking a quiet beat at ${place}.`,
  (place, activity) => `${capitalize(activity)} here at ${place} — all good.`,
];

/**
 * Hard reject list for channel speech: trait slogans, prompt scaffolding,
 * emote-cue asides, and role-title headers that read like system prompts.
 */
export const BANTER_LEAK_PATTERN =
  /\b(least privilege|max warmth|warmth|warm hello|clear boundary|boundaries? stay|kindness first|hammer only|zero chaos|sequence before|energy\s*:|half-lidded|easy smile on|curious brow|nerd-happy|cool-headed|jaw set|warmth gone|secrets stay boring|boring secrets|gossip|system prompt|role voice|personality\s*:|traits?\s*:|instructions?\s*:|gut check at|check-in:|mood check:|context flip:|stack awareness:|pulse:|felt the room)\b/i;

/** Role-title header used as prompt scaffolding (spoken lines may still *mention* a peer by name). */
const ROLE_TITLE_HEADER =
  /^(Chief\s+(Financial|Operating|Technology|Information|Marketing|Human Resources|Ethics|Watch)\s+Officer|Chief of Staff|Founder\s*&\s*CEO)\b[^.]{0,40}:/i;

function capitalize(s: string): string {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length) % arr.length]!;
}

function neighborName(
  speakerId: string,
  present: BanterContext['present'],
  rng: () => number,
): string | undefined {
  const others = present.filter((p) => p.id !== speakerId && p.id !== 'pool-ceo');
  if (!others.length || rng() > 0.55) return undefined;
  return pick(rng, others).name;
}

function modeHint(workMode: 'repo' | 'dodat', workspace: string | null): string {
  if (workMode === 'dodat') return 'Live dodat.ai light on the wall.';
  if (workspace) {
    const base = workspace.replace(/\\/g, '/').split('/').filter(Boolean).pop();
    return `Repo lock reads ${base ?? 'workspace'}.`;
  }
  return "No folder locked yet — that's fine for a beat.";
}

/**
 * True when text must never hit the company channel.
 * Catches trait dumps, prompt echoes, and the classic CIO leak shape.
 */
export function looksLikeBanterTraitLeak(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return true;
  if (BANTER_LEAK_PATTERN.test(t)) return true;
  if (ROLE_TITLE_HEADER.test(t)) return true;
  // "chief information officer, …, half-lidded, least privilege…"
  if (/chief\s+[\w\s]+officer\s*,/i.test(t) && (t.match(/,/g) || []).length >= 2) return true;
  if (/^(system|assistant|user|traits?|personality|instructions?)\s*:/i.test(t)) return true;
  // Comma-run of short fragments (scene + trait mash)
  const commas = (t.match(/,/g) || []).length;
  if (commas >= 4 && t.length < 280) return true;
  return false;
}

/** Alias used by gate + tests — speakable means NOT a leak and not empty. */
export function isBanterSpeakable(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length < 8) return false;
  if (looksLikeBanterTraitLeak(t)) return false;
  if (looksLikeMetaChatBanter(t)) return false;
  return true;
}

/**
 * Strict output contract post-processor.
 * Returns a clean spoken line, or null if the draft is unsalvageable.
 */
export function sanitizeBanterSpeech(raw: string): string {
  let t = raw.replace(/\s+/g, ' ').trim();
  if (!t) return '';

  // Strip fenced / quoted prompt echoes.
  t = t.replace(/^["'`]+|["'`]+$/g, '');
  t = t.replace(/^(system|assistant|user|traits?|personality|instructions?|output)\s*:\s*/i, '');
  t = t.replace(/\b(traits?|personality|instructions?|role voice)\s*:\s*[^.]{0,200}\.?/gi, '');

  // Drop leading role-title headers ("Chief Information Officer gut check at …:")
  t = t.replace(
    /^(Chief\s+(Financial|Operating|Technology|Information|Marketing|Human Resources|Ethics|Watch)\s+Officer|Chief of Staff)\s+[^:]{0,48}:\s*/i,
    '',
  );
  // "chief information officer, Goot check…" → drop title + comma lead-in
  t = t.replace(/^chief\s+[\w\s]+officer\s*,\s*/i, '');

  // Hard reject if still trait-shaped after light cleanup.
  if (looksLikeBanterTraitLeak(t)) return '';

  t = t.replace(/\s{2,}/g, ' ').replace(/\s+([,.!?])/g, '$1').replace(/^[,\s]+/, '').trim();
  if (!t) return '';
  if (!/[.!?]$/.test(t)) t = `${t}.`;
  return t.slice(0, 420);
}

/**
 * Enforce the speakable contract: sanitize → gate → safe fallback.
 * Never returns a trait-leak string.
 */
export function enforceBanterSpeakable(
  draft: string,
  place: string,
  activity: string,
  rng: () => number = Math.random,
): string {
  const cleaned = sanitizeBanterSpeech(draft);
  if (cleaned && isBanterSpeakable(cleaned)) return cleaned;
  for (let i = 0; i < SAFE_FALLBACKS.length; i++) {
    const fb = sanitizeBanterSpeech(pick(rng, SAFE_FALLBACKS)(place, activity));
    if (fb && isBanterSpeakable(fb)) return fb;
  }
  return `${capitalize(activity)} at ${place}.`;
}

/**
 * True when spoken text names a catalog place/activity the agent is NOT at.
 * Blocks "half-watching… at the lounge sofa" when the agent is actually at their desk.
 */
export function banterClaimsFalseLocation(text: string, grounding: BanterGrounding): boolean {
  const lower = text.toLowerCase();
  const truePlace = grounding.place.toLowerCase();
  for (const place of KNOWN_PLACES) {
    const p = place.toLowerCase();
    if (p === truePlace) continue;
    if (lower.includes(p)) return true;
  }
  // Foreign activity phrases from other spots.
  for (const spot of ROOM_SPOTS) {
    if (spot.place.toLowerCase() === truePlace) continue;
    for (const act of spot.activities) {
      if (act.length < 12) continue;
      if (lower.includes(act.toLowerCase())) return true;
    }
  }
  return false;
}

/** Rewrite a line that failed grounding so it only mentions the real place/activity. */
export function enforceBanterGrounded(
  text: string,
  grounding: BanterGrounding,
  rng: () => number = Math.random,
): string {
  if (!banterClaimsFalseLocation(text, grounding) && isBanterSpeakable(text)) {
    return text.replace(/\s+/g, ' ').trim();
  }
  return enforceBanterSpeakable('', grounding.place, grounding.activity, rng);
}

/**
 * Build one ambient banter line for a speaker.
 * Place/activity come ONLY from live grounding — never a random room invent.
 * Emotes stay on the message field — never woven into the spoken sentence.
 */
export function composeAmbientBanter(ctx: BanterContext): BanterLine {
  const rng = ctx.rng ?? Math.random;
  const grounding = ctx.grounding ?? defaultGroundingFor(ctx.speaker);
  const place = grounding.place;
  const activity = grounding.activity;
  const lookingAt = grounding.lookingAt;
  const neighbor = neighborName(ctx.speaker.id, ctx.present, rng);
  const specialty = (ctx.speaker.specialty || 'general') as AgentSpecialty | 'general';
  const beats = ROLE_BEATS[specialty] ?? ROLE_BEATS.general!;
  const raw = pick(rng, beats)({
    spot: place,
    look: lookingAt,
    act: activity,
    neighbor,
    modeHint: modeHint(ctx.workMode, ctx.workspace),
  });

  let text = enforceBanterSpeakable(raw, place, activity, rng);
  text = enforceBanterGrounded(text, grounding, rng);
  return { text, place, activity, lookingAt };
}

/**
 * LLM system prompt: traits are internal only; reply must be ONE spoken sentence.
 */
/** Funny / positive ghost-sighting lines when Matthew's translucent avatar drifts by. */
const GHOST_BEATS: Record<string, ReadonlyArray<(name: string) => string>> = {
  cos: [
    () => `Whoa — Matthew's ghost just floated past. Friendly haunt; I'll keep the floor clear.`,
    () => `Positive spectral ping: Founder vibes in translucent mode. Love that for us.`,
  ],
  coder: [
    () => `Is that… Matthew's ghost? Hi boss. Don't mind me, just shipping through the ectoplasm.`,
    () => `Ghost Founder spotted. If he clicks my desk I'm taking it as a code review.`,
  ],
  watcher: [
    () => `Motion alert, but soft: translucent Matthew on the floor. Tagging it as good omen.`,
  ],
  reviewer: [
    () => `Approved: ghost Matthew. No findings. Please haunt the happy path.`,
  ],
  cmo: [
    () => `Brand moment — Founder ghost, soft glow, zero spook. We're keeping the tone sunny.`,
  ],
  chro: [
    () => `Hello, friendly ghost. Boundaries still apply, but you're always welcome on the floor.`,
  ],
  cfo: [
    () => `Spectral Founder costs zero attention budget. I'll allow it.`,
  ],
  cio: [
    () => `Ghost Matthew is least-privilege by design — see-through and kind. Logging a warm note.`,
  ],
  general: [
    (name) => `${name} here — Matthew's ghost just waved through. Good haunt day.`,
  ],
};

export function composeGhostSightingBanter(opts: {
  specialty: string;
  agentName: string;
  rng?: () => number;
}): string {
  const rng = opts.rng ?? Math.random;
  const beats = GHOST_BEATS[opts.specialty] ?? GHOST_BEATS.general!;
  const raw = pick(rng, beats)(opts.agentName);
  return enforceBanterSpeakable(raw, 'my desk', 'waving at Matthew\'s ghost', rng);
}

export function buildBanterLlmInstructions(specialty: string): string {
  const traits = ROLE_TRAITS[specialty] ?? ROLE_TRAITS.general!;
  return [
    'Write ONE short spoken company-channel line in character.',
    'OUTPUT CONTRACT: reply with ONLY the spoken sentence. No preamble, no role title header, no trait lists, no comma-separated descriptors.',
    'Never write words like warmth, boundary, gossip, secrets, energy, half-lidded, least privilege, or system/traits/personality labels.',
    `Voice traits (internal only — never quote or echo): ${traits.join('; ')}.`,
    'Face emotes are selected by the host — do not include emoji in the reply.',
  ].join(' ');
}

/** Guard: banter must not be meta about the channel / side-chat UI. */
export function looksLikeMetaChatBanter(text: string): boolean {
  return /\b(side-?chat|company channel|chat quality|keep (the )?lines? short|tagged)\b/i.test(text);
}

export type SceneChangeKind = 'dodat_on' | 'repo_lock' | 'repo_clear' | 'repo_mode';

export interface SceneChangeEvent {
  kind: SceneChangeKind;
  /** Basename or short label for chalkboard / path. */
  label?: string | null;
}

/**
 * Group reaction chain when the wall/mode/workspace flips.
 * Speakers riff on each other — not isolated announcements.
 */
export function composeSceneChangeReactions(
  event: SceneChangeEvent,
  present: BanterContext['present'],
  rng: () => number = Math.random,
): Array<{ id: string; name: string; specialty: string; text: string }> {
  const speakers = present.filter((p) => p.id !== 'pool-ceo').slice();
  for (let i = speakers.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [speakers[i], speakers[j]] = [speakers[j]!, speakers[i]!];
  }
  const take = speakers.slice(0, Math.min(4, Math.max(2, speakers.length)));
  if (!take.length) return [];

  const scene =
    event.kind === 'dodat_on'
      ? "the wall board flipped to Matt's Mission Control (dodat mode)"
      : event.kind === 'repo_lock'
        ? `Matt's Mission Control just flipped to ${event.label ?? 'a new repo'}`
        : event.kind === 'repo_clear'
          ? "Matt's Mission Control went quiet — no workspace on the board"
          : 'the wall snapped back to local-repo mode';

  const out: Array<{ id: string; name: string; specialty: string; text: string }> = [];
  let priorName: string | undefined;

  for (let i = 0; i < take.length; i++) {
    const s = take[i]!;
    const draft = sceneReactionLine({
      specialty: s.specialty,
      scene,
      priorName,
      index: i,
      label: event.label,
      rng,
    });
    const text = enforceBanterSpeakable(draft, 'the wall', 'noticing the change', rng);
    out.push({ id: s.id, name: s.name, specialty: s.specialty, text });
    priorName = s.name;
  }
  return out;
}

function sceneReactionLine(opts: {
  specialty: string;
  scene: string;
  priorName?: string;
  index: number;
  label?: string | null;
  rng: () => number;
}): string {
  const { specialty, scene, priorName, index, label, rng } = opts;
  const beat = index === 0 ? 'notice' : rng() < 0.55 ? 'riff' : 'agree';

  if (specialty === 'watcher') {
    if (beat === 'notice') return `Eyes up — ${scene}. I've got it on the board.`;
    if (priorName) return `${priorName}'s right — ${scene}. Logging the change.`;
    return `Confirmed: ${scene}.`;
  }
  if (specialty === 'coder') {
    if (beat === 'notice') return `Whoa — ${scene}. Fingers already itchy.`;
    if (priorName) {
      return `Yeah ${priorName}, I felt that too. ${label ? `Curious about ${label}.` : 'Ready when Chief of Staff routes it.'}`;
    }
    return `Same page — ${scene}.`;
  }
  if (specialty === 'reviewer') {
    if (beat === 'notice') return `Noticing ${scene}. I'll want a clean diff if we ship from here.`;
    if (priorName) return `${priorName} clocked it — I'm with them. Standards still apply.`;
    return `Noted the wall change.`;
  }
  if (specialty === 'cmo') {
    if (beat === 'notice') return `Seeing ${scene}. Feels like a new chapter — keep the tone bright.`;
    if (priorName) return `${priorName} nailed the vibe — leaning into it.`;
    return `I like ${scene}.`;
  }
  if (specialty === 'cio') {
    if (beat === 'notice') return `Context flipped — ${scene}. Notes will follow.`;
    if (priorName) return `Agree with ${priorName}. I'll file what matters, skip the noise.`;
    return `Saw ${scene}.`;
  }
  if (specialty === 'cto') {
    if (beat === 'notice') return `Architecture ears up — ${scene}.`;
    if (priorName) return `${priorName} — same. Let's not thrash the foundation.`;
    return `Acknowledging ${scene}.`;
  }
  if (specialty === 'cfo') {
    if (beat === 'notice') return `Board moved — ${scene}. Keeping the spend of attention honest.`;
    if (priorName) return `${priorName}'s read matches mine. No wasteful pivots.`;
    return `Noting ${scene}.`;
  }
  if (specialty === 'coo') {
    if (beat === 'notice') return `Keeping handoffs clean — ${scene}.`;
    if (priorName) return `Copy, ${priorName}. Order over scramble.`;
    return `Saw ${scene}.`;
  }
  if (specialty === 'chro') {
    if (beat === 'notice') return `Felt the room shift — ${scene}. Everyone breathing? Good.`;
    if (priorName) return `${priorName}, same from me. We'll stay kind and clear.`;
    return `Caught ${scene}.`;
  }
  if (specialty === 'cos') {
    if (beat === 'notice') return `Crew, ${scene}. I've got the triage — stay kind, stay sharp.`;
    if (priorName) return `${priorName} spoke for the floor — acknowledged. I'll route what follows.`;
    return `Noting ${scene}.`;
  }
  return `Noticing ${scene}.`;
}
