import { describe, expect, it } from 'vitest';
import {
  AGENT_POSITION_QUANTUM_M,
  diffQuantizeAgentPositions,
  type AgentPositionMap,
} from '../src/state/agentPositions.ts';

describe('diffQuantizeAgentPositions', () => {
  it('returns the same reference when movement is below the quantum', () => {
    const prev: AgentPositionMap = {
      'ollama:pool-coder': { x: 1, z: 2, name: 'Coder', activity: 'type' },
    };
    const next: AgentPositionMap = {
      'ollama:pool-coder': {
        x: 1 + AGENT_POSITION_QUANTUM_M / 3,
        z: 2 - AGENT_POSITION_QUANTUM_M / 4,
        name: 'Coder',
        activity: 'type',
      },
    };
    const out = diffQuantizeAgentPositions(prev, next);
    expect(out).toBe(prev);
  });

  it('emits a quantized map when position crosses the quantum', () => {
    const prev: AgentPositionMap = {
      a: { x: 0, z: 0, name: 'A' },
    };
    const next: AgentPositionMap = {
      a: { x: 0.12, z: -0.08, name: 'A' },
    };
    const out = diffQuantizeAgentPositions(prev, next, 0.05);
    expect(out).not.toBe(prev);
    expect(out.a!.x).toBe(0.1);
    expect(out.a!.z).toBe(-0.1);
  });

  it('treats activity / station changes as meaningful even if coords are stable', () => {
    const prev: AgentPositionMap = {
      a: { x: 1, z: 1, name: 'A', activity: 'idle', stationId: null },
    };
    const next: AgentPositionMap = {
      a: { x: 1.01, z: 1.01, name: 'A', activity: 'type', stationId: 'desk:0' },
    };
    const out = diffQuantizeAgentPositions(prev, next);
    expect(out).not.toBe(prev);
    expect(out.a!.activity).toBe('type');
    expect(out.a!.stationId).toBe('desk:0');
  });
});
