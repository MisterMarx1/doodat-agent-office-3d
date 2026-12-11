/**
 * Isolate agent-event-store between tests so whisper/probe appends
 * do not leak across files or pollute repo logs/.
 */
import { afterEach, beforeEach } from 'vitest';
import {
  createMemoryAgentEventStore,
  setAgentEventStore,
} from '../server/local-agent/agent-event-store.ts';
import { clearLastDodatProbe } from '../server/local-agent/office-health-store.ts';

beforeEach(() => {
  setAgentEventStore(createMemoryAgentEventStore());
  clearLastDodatProbe();
});

afterEach(() => {
  setAgentEventStore(null);
  clearLastDodatProbe();
});
