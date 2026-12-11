/**
 * Ambient company-channel banter — room-aware, role-voiced, dark-empath.
 *
 * Warm and kind on the surface; not a pushover — firm if needled.
 * Lines are about the office world (place, gaze, activity, neighbors), not meta about chat.
 * Each specialty speaks in its own topical voice (coder ≠ marketer ≠ info-sec).
 */
import type { AgentSpecialty, PoolAgent } from './pool.ts';

export interface BanterContext {
  speaker: Pick<PoolAgent, 'id' | 'name' | 'specialty' | 'roleLabel' | 'status'>;
  /** Other people currently in the office (idle/busy). */
  present: ReadonlyArray<Pick<PoolAgent, 'id' | 'name' | 'specialty' | 'status'>>;
  workMode: 'repo' | 'doodat';
  workspace: string | null;
  /** Optional face emote already chosen for this line (woven into phrasing). */
  emote?: string;
  rng?: () => number;
}

export interface BanterLine {
  text: string;
  place: string;
  activity: string;
  lookingAt: string;
}

const ROOM_SPOTS = [
  { place: 'my desk', looking: 'the monitor glow', activities: ['tapping a key rhythm', 'leaning back in the chair', 'scanning the open tabs'] },
  { place: 'the lounge sofa', looking: 'the coffee table magazines', activities: ['stretching out', 'sipping something warm', 'half-watching the room'] },
  { place: 'the ping-pong corner', looking: 'the paddle rack', activities: ['bouncing a ball once', 'keeping score in my head', 'waiting for a partner'] },
  { place: 'the cafe table', looking: 'the espresso machine', activities: ['warming my hands on a mug', 'people-watching', 'jotting a note'] },
  { place: 'the meeting glass', looking: 'the whiteboard ghosts of last stand-up', activities: ['pacing the threshold', 'rewinding a decision', 'tidying a marker'] },
  { place: 'by the beanbag', looking: 'the collab rug', activities: ['dropping into the soft seat', 'loosening my shoulders', 'listening to the HVAC hum'] },
  { place: 'near the wall clock', looking: 'the second hand', activities: ['checking the hour without rushing', 'resetting my pace', 'smiling at nobody in particular'] },
  { place: 'the arcade glow', looking: 'the cabinet lights', activities: ['eyeing a high score', 'giving the button a tap', 'cheering under my breath'] },
] as const;

/** Role voice — topical, fun, personality-rich; never chat-meta. */
const ROLE_BEATS: Record<
  string,
  ReadonlyArray<(ctx: { spot: string; look: string; act: string; neighbor?: string; emoteCue: string; modeHint: string }) => string>
> = {
  cos: [
    ({ spot, look, act, neighbor, emoteCue }) =>
      `From ${spot}, ${act} while ${look} catches my eye${emoteCue}. ${neighbor ? `${neighbor} looks steady —` : ''}I'll keep the floor clear without smothering anyone.`,
    ({ spot, act, neighbor, emoteCue }) =>
      `${act} at ${spot}${emoteCue}. Kind ship, firm rails — ${neighbor ? `if ${neighbor} drifts, I'll nudge` : `I'll nudge if anyone drifts`}, not nag.`,
  ],
  cfo: [
    ({ spot, look, act, emoteCue, modeHint }) =>
      `Chief Financial Officer check-in: ${act} at ${spot}, eyes on ${look}${emoteCue}. ${modeHint} Burn rate of attention stays low — that's a win.`,
    ({ spot, act, neighbor, emoteCue }) =>
      `${act} by ${spot}${emoteCue}. Resources feel tidy${neighbor ? `; ${neighbor} isn't burning cycles either` : ''}. Happy to lock a path when Matthew's ready.`,
  ],
  coo: [
    ({ spot, look, act, neighbor, emoteCue }) =>
      `Chief Operating Officer pulse from ${spot}: ${act}, glancing at ${look}${emoteCue}. Dispatch lane's open${neighbor ? ` — ${neighbor} could take a handoff` : ''}. Smooth is the kindness.`,
    ({ spot, act, emoteCue }) =>
      `${act} near ${spot}${emoteCue}. Chief Operating Officer mode: sequence before scramble. Warm smile, zero chaos tolerance if someone gums the queue.`,
  ],
  cto: [
    ({ spot, look, act, neighbor, emoteCue }) =>
      `Chief Technology Officer daydream at ${spot}: ${act}, staring at ${look}${emoteCue}. Architecture itch without the drama${neighbor ? `; ${neighbor} might enjoy the spike` : ''}.`,
    ({ spot, act, emoteCue }) =>
      `${act} from ${spot}${emoteCue}. Chief Technology Officer brain wants a clean interface and a mean edge case. Friendly until the abstraction leaks — then I cut.`,
  ],
  cio: [
    ({ spot, look, act, emoteCue }) =>
      `Chief Information Officer gut check at ${spot}: ${act}, watching ${look}${emoteCue}. Least privilege for gossip, max warmth for people. Secrets stay boring on purpose.`,
    ({ spot, act, neighbor, emoteCue }) =>
      `${act} by ${spot}${emoteCue}. Chief Information Officer habit — label the context, don't hoard it${neighbor ? `. ${neighbor} can have the sanitized notes` : ''}.`,
  ],
  cmo: [
    ({ spot, look, act, neighbor, emoteCue }) =>
      `Chief Marketing Officer ear at ${spot}: ${act}, clocking ${look}${emoteCue}. Tone stays sunny and specific${neighbor ? `; ${neighbor} would make a great cameo line` : ''}. No empty slogans.`,
    ({ spot, act, emoteCue }) =>
      `${act} near ${spot}${emoteCue}. Chief Marketing Officer instinct: make the room feel inviting, then protect the message if someone turns it sour.`,
  ],
  chro: [
    ({ spot, look, act, neighbor, emoteCue }) =>
      `Chief Human Resources Officer pulse from ${spot}: ${act}, soft focus on ${look}${emoteCue}. ${neighbor ? `${neighbor} seems alright —` : ''}Stretch is allowed; cruelty isn't.`,
    ({ spot, act, emoteCue }) =>
      `${act} at ${spot}${emoteCue}. Chief Human Resources Officer energy: warm hello, clear boundary. Kindness first; hammer only if someone tests it.`,
  ],
  coder: [
    ({ spot, look, act, neighbor, emoteCue }) =>
      `Keyboard warmth at ${spot}: ${act}, squinting at ${look}${emoteCue}. One neat function would make my day${neighbor ? `; ${neighbor} can pair if they want` : ''}.`,
    ({ spot, act, emoteCue }) =>
      `${act} by ${spot}${emoteCue}. Happy to ship something small and sharp. Joke around — just don't break the build on purpose.`,
  ],
  watcher: [
    ({ spot, look, act, neighbor, emoteCue }) =>
      `Sentinel quiet at ${spot}: ${act}, tracking ${look}${emoteCue}. Board's calm${neighbor ? `; I've got ${neighbor} in peripheral` : ''}. I'll speak up when the pattern shifts.`,
    ({ spot, act, emoteCue }) =>
      `${act} near ${spot}${emoteCue}. Watching is kindness too — catch the snag early, stay sweet until someone hides the snag.`,
  ],
  reviewer: [
    ({ spot, look, act, neighbor, emoteCue }) =>
      `Reviewer perch at ${spot}: ${act}, studying ${look}${emoteCue}. Happy path first, then the nasty corner${neighbor ? ` — ${neighbor}, save me a diff` : ''}.`,
    ({ spot, act, emoteCue }) =>
      `${act} by ${spot}${emoteCue}. I'll rubber-stamp joyfully when it's clean. If it's sloppy, I'll say so without theater.`,
  ],
  ceo: [
    ({ spot, act, emoteCue }) => `${act} at ${spot}${emoteCue}. Direction holds; the crew's got room to move.`,
  ],
  general: [
    ({ spot, act, emoteCue }) => `${act} at ${spot}${emoteCue}. Present and pleasant.`,
  ],
};

const EMOTE_CUES: Record<string, string> = {
  '😊': ', easy smile on',
  '😄': ', grinning a little',
  '😁': ', bright-eyed',
  '🙂': '',
  '😉': ', with a wink',
  '😌': ', unhurried',
  '😍': ', delighted',
  '😎': ', cool-headed',
  '🤓': ', nerd-happy',
  '🧐': ', curious brow up',
  '🤔': ', thoughtfully',
  '😅': ', wry',
  '🫡': ', sharp and ready',
  '😴': ', half-lidded',
  '😤': ', jaw set — still polite',
  '😠': ', warmth gone thin',
};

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

function modeHint(workMode: 'repo' | 'doodat', workspace: string | null): string {
  if (workMode === 'doodat') return 'Live doodat.ai light on the wall.';
  if (workspace) {
    const base = workspace.replace(/\\/g, '/').split('/').filter(Boolean).pop();
    return `Repo lock reads ${base ?? 'workspace'}.`;
  }
  return "No folder locked yet — that's fine for a beat.";
}

function emoteCue(emote: string): string {
  return EMOTE_CUES[emote] ?? '';
}

/**
 * Build one ambient banter line for a speaker: place + activity + gaze + neighbors +
 * face emote woven into a role-true, dark-empath voice.
 */
export function composeAmbientBanter(ctx: BanterContext): BanterLine {
  const rng = ctx.rng ?? Math.random;
  const spot = pick(rng, ROOM_SPOTS);
  const activity = pick(rng, spot.activities);
  const lookingAt = spot.looking;
  const place = spot.place;
  const neighbor = neighborName(ctx.speaker.id, ctx.present, rng);
  const specialty = (ctx.speaker.specialty || 'general') as AgentSpecialty | 'general';
  const beats = ROLE_BEATS[specialty] ?? ROLE_BEATS.general!;
  const text = pick(rng, beats)({
    spot: place,
    look: lookingAt,
    act: activity,
    neighbor,
    emoteCue: emoteCue(ctx.emote ?? '🙂'),
    modeHint: modeHint(ctx.workMode, ctx.workspace),
  });

  return { text: text.slice(0, 420), place, activity, lookingAt };
}

/** Guard: banter must not be meta about the channel / side-chat UI. */
export function looksLikeMetaChatBanter(text: string): boolean {
  return /\b(side-?chat|company channel|chat quality|keep (the )?lines? short|tagged)\b/i.test(text);
}

export type SceneChangeKind = 'doodat_on' | 'repo_lock' | 'repo_clear' | 'repo_mode';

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
    event.kind === 'doodat_on'
      ? 'the LED TV just lit up with doodat.ai'
      : event.kind === 'repo_lock'
        ? `Matt's Mission Control just flipped to ${event.label ?? 'a new repo'}`
        : event.kind === 'repo_clear'
          ? "Matt's Mission Control went quiet — no workspace on the board"
          : 'the wall snapped back to local-repo mode';

  const out: Array<{ id: string; name: string; specialty: string; text: string }> = [];
  let priorName: string | undefined;

  for (let i = 0; i < take.length; i++) {
    const s = take[i]!;
    const text = sceneReactionLine({
      specialty: s.specialty,
      scene,
      priorName,
      index: i,
      label: event.label,
      rng,
    });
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
    if (beat === 'notice') return `Chief Marketing Officer mood check: ${scene}. Feels like a new chapter — keep the tone bright.`;
    if (priorName) return `${priorName} nailed the vibe — leaning into it.`;
    return `Chief Marketing Officer likes ${scene}.`;
  }
  if (specialty === 'cio') {
    if (beat === 'notice') return `Chief Information Officer context flip: ${scene}. Least privilege still holds; notes will follow.`;
    if (priorName) return `Agree with ${priorName}. I'll file what matters, skip the noise.`;
    return `Chief Information Officer saw ${scene}.`;
  }
  if (specialty === 'cto') {
    if (beat === 'notice') return `Chief Technology Officer stack awareness: ${scene}. Architecture ears up.`;
    if (priorName) return `${priorName} — same. Let's not thrash the foundation.`;
    return `Chief Technology Officer acknowledges ${scene}.`;
  }
  if (specialty === 'cfo') {
    if (beat === 'notice') return `Chief Financial Officer notes the board moved — ${scene}. Attention budget stays honest.`;
    if (priorName) return `${priorName}'s read matches mine. No wasteful pivots.`;
    return `Chief Financial Officer notes ${scene}.`;
  }
  if (specialty === 'coo') {
    if (beat === 'notice') return `Chief Operating Officer pulse: ${scene}. I'll keep the handoffs clean.`;
    if (priorName) return `Copy, ${priorName}. Sequence over scramble.`;
    return `Chief Operating Officer saw ${scene}.`;
  }
  if (specialty === 'chro') {
    if (beat === 'notice') return `Chief Human Resources Officer felt the room shift — ${scene}. Everyone breathing? Good.`;
    if (priorName) return `${priorName}, same warmth from me. Boundaries stay kind and clear.`;
    return `Chief Human Resources Officer caught ${scene}.`;
  }
  if (specialty === 'cos') {
    if (beat === 'notice') return `Crew, ${scene}. Chief of Staff has the triage — stay kind, stay sharp.`;
    if (priorName) return `${priorName} spoke for the floor — acknowledged. I'll route what follows.`;
    return `Chief of Staff notes ${scene}.`;
  }
  return `Noticing ${scene}.`;
}
