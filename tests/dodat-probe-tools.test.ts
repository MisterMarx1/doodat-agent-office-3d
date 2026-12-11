import { describe, expect, it, vi } from 'vitest';
import { formatDodatProbe, probeDodatSite } from '../server/local-agent/browse-dodat.ts';
import { buildJobMarkdown, hierarchyFor } from '../server/local-agent/job-description.ts';
import { computeOfficeHealth, buildWatchOfficerAlert } from '../server/local-agent/office-health.ts';
import { clearLastDodatProbe, getLastDodatProbe, recordDodatProbe } from '../server/local-agent/office-health-store.ts';
import { AgentPool, DEFAULT_CREW } from '../server/local-agent/pool.ts';
import { PROBE_DODAT_DEF, runTool, toolDefsForLoop } from '../server/local-agent/tools.ts';
import {
  createHzThrottle,
  isInCameraView,
  isInFrustum,
  shouldUpdateAgentFrame,
  updateCameraFrustum,
} from '../src/office/perf/frameHooks.ts';
import * as THREE from 'three';

describe('probe_dodat tool registry', () => {
  it('exposes probe_dodat only in dodat mode loops', () => {
    const repo = toolDefsForLoop(0, 'repo');
    const dodat = toolDefsForLoop(0, 'dodat');
    expect(repo.some((t) => (t as { function?: { name?: string } }).function?.name === 'probe_dodat')).toBe(false);
    expect(dodat.some((t) => (t as { function?: { name?: string } }).function?.name === 'probe_dodat')).toBe(true);
    expect(PROBE_DODAT_DEF.function.name).toBe('probe_dodat');
  });

  it('runTool probe_dodat records metrics for Watch Officer', async () => {
    clearLastDodatProbe();
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html><head><title>dodat</title><meta name="viewport" content="w"></head><body><script></script></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    const r = await runTool('/tmp', 'probe_dodat', {});
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(/probe_dodat ok/);
    expect(getLastDodatProbe()?.title).toBe('dodat');
    spy.mockRestore();
  });
});

describe('Chief Watch Officer health', () => {
  it('builds CoS-only alerts and never targets Founder', () => {
    const pool = new AgentPool();
    const metrics = computeOfficeHealth({
      pool,
      tasks: [{ phase: 'error' }, { phase: 'error' }, { phase: 'done' }],
      dodatProbe: {
        ok: false,
        url: 'https://dodat.ai',
        vitals: { scriptTags: 0, imgTags: 0, stylesheetLinks: 0, hasViewportMeta: false, consoleHints: ['x', 'y', 'z'] },
        vitalsHint: 'fail',
        probedAt: Date.now(),
      },
    });
    expect(metrics.flags.length).toBeGreaterThan(0);
    const alert = buildWatchOfficerAlert(metrics, 'workload');
    expect(alert?.reportToId).toBe('pool-cos');
    expect(alert?.delegate?.name).toBe('Chief Financial Officer');
  });
});

describe('org chart job descriptions', () => {
  it('lists ethics and watch under Chief of Staff', () => {
    const cos = hierarchyFor('cos', 'Chief of Staff');
    expect(cos.reports).toContain('Chief Ethics Officer');
    expect(cos.reports).toContain('Chief Watch Officer');
    expect(hierarchyFor('ethics', 'Chief Ethics Officer').reportsTo).toBe('Chief of Staff');
    expect(hierarchyFor('sentinel', 'Chief Watch Officer').reportsTo).toBe('Chief of Staff');
    const ethics = DEFAULT_CREW.find((c) => c.id === 'pool-ethics')!;
    expect(buildJobMarkdown(ethics)).toMatch(/Chief of Staff/);
  });
});

describe('frame hooks', () => {
  it('throttles and gates agent frames', () => {
    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    cam.position.set(0, 5, 10);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    expect(typeof isInCameraView(cam, 0, 1, 0)).toBe('boolean');
    expect(shouldUpdateAgentFrame('a', 0, true)).toBe(true);
    expect(shouldUpdateAgentFrame('a', 1, false) || shouldUpdateAgentFrame('a', 15, false)).toBeTypeOf('boolean');
    const tick = createHzThrottle(10);
    expect(tick(0)).toBe(true);
    expect(tick(0.01)).toBe(false);
  });

  it('shares one frustum build across agents', () => {
    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    cam.position.set(0, 5, 10);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    const frustum = updateCameraFrustum(cam);
    expect(isInFrustum(frustum, cam, 0, 1, 0)).toBe(isInCameraView(cam, 0, 1, 0));
    expect(isInFrustum(frustum, cam, 0, 1, 2, 1.8)).toBeTypeOf('boolean');
  });
});

describe('formatDodatProbe', () => {
  it('formats a synthetic probe', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html><title>Hi</title></html>', { status: 200 }),
    );
    const p = await probeDodatSite('https://dodat.ai');
    recordDodatProbe(p);
    expect(formatDodatProbe(p)).toMatch(/status=200/);
    spy.mockRestore();
  });
});
