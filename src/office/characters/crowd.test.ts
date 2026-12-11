import { describe, expect, it } from 'vitest';
import type { AgentState } from '../../../shared/protocol.ts';
import { DESKS, EXIT_SPOTS } from '../layout.ts';
import { NavGrid } from '../nav/grid.ts';
import {
  Crowd,
  partitionSeparationAgents,
  separationNeighborPairs,
  type CrowdAgent,
  type Phase,
} from './crowd.ts';

const grid = new NavGrid();
const ANIM = { animate: true, speed: 1 };

function agent(key: string, state: AgentState, deskIndex: number): CrowdAgent {
  return { key, state, deskIndex };
}

/** Advance the crowd; asserts walking characters always stay on walkable cells. */
function run(crowd: Crowd, seconds: number, opts = ANIM) {
  const dt = 1 / 30;
  for (let t = 0; t < seconds; t += dt) {
    crowd.update(dt, opts);
    for (const s of crowd.list()) {
      if (s.phase === 'walking') {
        expect(grid.isWalkable(s.x, s.z), `${s.key} walked into a blocked cell at (${s.x.toFixed(2)}, ${s.z.toFixed(2)})`).toBe(true);
      }
    }
  }
}

function freshCrowd(): Crowd {
  const crowd = new Crowd(grid);
  run(crowd, 2); // leave the "initial snapshot" window so new agents walk in from the door
  return crowd;
}

describe('Crowd simulation', () => {
  it('snaps agents present at start directly to their spots', () => {
    const crowd = new Crowd(grid);
    crowd.sync([agent('a', 'working', 3)]);
    const s = crowd.get('a')!;
    expect(s.phase).toBe('idle');
    expect(s.sit).toBe(1);
    expect(Math.hypot(s.x - DESKS[3].seat.x, s.z - DESKS[3].seat.z)).toBeLessThan(0.1);
  });

  it('walks a new working agent from the door to its desk and sits down to type', () => {
    const crowd = freshCrowd();
    crowd.sync([agent('a', 'working', 7)]);
    const s = crowd.get('a')!;
    expect(s.phase).toBe('entering');
    run(crowd, 40);
    expect(s.phase).toBe('idle');
    expect(s.activity).toBe('type');
    expect(s.sit).toBeCloseTo(1, 3);
    expect(s.seatedDesk).toBe(7);
    expect(s.fade).toBeCloseTo(1, 3);
  });

  it('handles every state transition for ten agents without leaving the walkable area', () => {
    const crowd = freshCrowd();
    const states: AgentState[] = ['working', 'available', 'waiting', 'done', 'error', 'unknown', 'available', 'working', 'available', 'working'];
    const list = states.map((st, i) => agent(`k${i}`, st, i));
    crowd.sync(list);
    run(crowd, 45);
    for (const s of crowd.list()) expect(['idle', 'walking', 'settling', 'rising']).toContain(s.phase);
    // rotate states a few times
    for (let round = 1; round < 4; round++) {
      crowd.sync(list.map((a, i) => ({ ...a, state: states[(i + round * 3) % states.length] })));
      run(crowd, 30);
    }
  });

  it('available agents reserve distinct points of interest', () => {
    const crowd = freshCrowd();
    const list = Array.from({ length: 8 }, (_, i) => agent(`w${i}`, 'available', i));
    crowd.sync(list);
    run(crowd, 40);
    const spots = crowd.list().map((s) => s.spot?.id);
    const poiSpots = spots.filter((id) => id?.startsWith('poi:'));
    expect(new Set(poiSpots).size).toBe(poiSpots.length);
  });

  it('celebrates when done, then relaxes in the chair', () => {
    const crowd = freshCrowd();
    crowd.sync([agent('a', 'working', 0)]);
    run(crowd, 40);
    crowd.sync([agent('a', 'done', 0)]);
    run(crowd, 4);
    const s = crowd.get('a')!;
    expect(s.celebrateCount).toBe(1);
    run(crowd, 15);
    expect(s.activity).toBe('relax');
    expect(s.sit).toBeCloseTo(1, 3);
  });

  it('sends disconnected agents to the exit area as grey ghosts, and removed agents out of the door', () => {
    const crowd = freshCrowd();
    crowd.sync([agent('a', 'working', 2)]);
    run(crowd, 40);
    crowd.sync([agent('a', 'disconnected', 2)]);
    run(crowd, 40);
    const s = crowd.get('a')!;
    expect(s.phase).toBe('idle');
    expect(EXIT_SPOTS.some((e) => Math.hypot(e.x - s.x, e.z - s.z) < 0.1)).toBe(true);
    expect(s.grey).toBeCloseTo(1, 3);
    expect(s.fade).toBeLessThan(0.5);
    crowd.sync([]);
    expect(crowd.get('a')!.leaving).toBe(true);
    run(crowd, 30);
    expect(crowd.get('a')).toBeUndefined();
  });

  it('gives agents without a desk an overflow seat', () => {
    const crowd = freshCrowd();
    crowd.sync([agent('x', 'working', -1)]);
    run(crowd, 45);
    const s = crowd.get('x')!;
    expect(s.activity).toBe('laptop');
    expect(s.sit).toBeCloseTo(1, 3);
    expect(s.spot?.id.startsWith('poi:meeting-')).toBe(true);
  });

  it('snaps instead of walking when animations are disabled', () => {
    const crowd = freshCrowd();
    crowd.sync([agent('a', 'working', 5)]);
    run(crowd, 0.1, { animate: false, speed: 1 });
    const s = crowd.get('a')!;
    expect(s.phase).toBe('idle');
    expect(s.seatedDesk).toBe(5);
    crowd.sync([]);
    run(crowd, 0.1, { animate: false, speed: 1 });
    expect(crowd.get('a')).toBeUndefined();
  });

  it('ends a ping-pong rally the moment one player leaves the other paddle', () => {
    const crowd = new Crowd(grid);
    crowd.sync([agent('a', 'available', 0), agent('b', 'available', 1)]);
    run(crowd, 0.05, { animate: false, speed: 1 });
    const a = crowd.get('a')!;
    const b = crowd.get('b')!;
    const p1 = { id: 'poi:pingpong-1', x: 0, z: 5, yaw: 0, seat: null, activity: 'play' as const, res: 'poi:pingpong-1' };
    const p2 = { id: 'poi:pingpong-2', x: 2, z: 5, yaw: Math.PI, seat: null, activity: 'play' as const, res: 'poi:pingpong-2' };
    a.phase = 'idle';
    b.phase = 'idle';
    a.spot = p1;
    b.spot = p2;
    a.activity = 'play';
    b.activity = 'play';
    a.x = p1.x;
    a.z = p1.z;
    b.x = p2.x;
    b.z = p2.z;
    const reservations = (crowd as unknown as { reservations: Map<string, string> }).reservations;
    reservations.set('poi:pingpong-1', 'a');
    reservations.set('poi:pingpong-2', 'b');
    expect(crowd.pingPongRallyLive()).toBe(true);

    // B walks away — release their paddle reservation the way setGoal does.
    reservations.delete('poi:pingpong-2');
    b.spot = { id: 'desk:1:side', x: 4, z: 0, yaw: 0, seat: null, activity: 'idle', res: null };
    b.activity = 'idle';
    run(crowd, 0.2, { animate: false, speed: 1 });

    expect(crowd.pingPongRallyLive()).toBe(false);
    expect(a.activity).not.toBe('play');
    expect(a.spot?.res?.startsWith('poi:pingpong')).toBeFalsy();
  });
});

describe('separationNeighborPairs (idle skip)', () => {
  function views(phases: Phase[]) {
    return phases.map((phase) => ({ phase }));
  }

  it('returns no pairs when all eligible agents are idle', () => {
    const { movers, anchors } = partitionSeparationAgents(views(['idle', 'idle', 'idle', 'settling']));
    expect(movers).toEqual([]);
    expect(anchors).toHaveLength(4);
    expect(separationNeighborPairs(movers, anchors)).toEqual([]);
  });

  it('only emits pairs that include at least one walker', () => {
    // indices: 0 idle, 1 walking, 2 gone (excluded), 3 walking, 4 idle
    const agents = [
      { phase: 'idle' as const },
      { phase: 'walking' as const },
      { phase: 'gone' as const },
      { phase: 'walking' as const },
      { phase: 'idle' as const },
    ];
    const { movers, anchors } = partitionSeparationAgents(agents);
    expect(movers).toEqual([1, 3]);
    expect(anchors).toEqual([0, 4]);
    const pairs = separationNeighborPairs(movers, anchors);
    expect(pairs).toContainEqual([1, 3]); // walker–walker
    expect(pairs).toContainEqual([0, 1]); // idle–walker
    expect(pairs).toContainEqual([1, 4]);
    expect(pairs).toContainEqual([0, 3]);
    expect(pairs).toContainEqual([3, 4]);
    expect(pairs).toHaveLength(5);
    // No idle–idle pair [0, 4]
    expect(pairs.some(([i, j]) => i === 0 && j === 4)).toBe(false);
  });

  it('stays cheap at n≈14 with few walkers', () => {
    const agents = Array.from({ length: 14 }, (_, i) => ({
      phase: (i < 2 ? 'walking' : 'idle') as Phase,
    }));
    const { movers, anchors } = partitionSeparationAgents(agents);
    const pairs = separationNeighborPairs(movers, anchors);
    // 1 walker–walker + 2×12 walker–anchor = 25 (not C(14,2)=91)
    expect(movers).toHaveLength(2);
    expect(pairs).toHaveLength(1 + 2 * 12);
  });
});
