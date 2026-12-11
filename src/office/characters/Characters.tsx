import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { matchesFilters, useOfficeStore } from '../../state/store.ts';
import { updateCameraFrustum } from '../perf/frameHooks.ts';
import { animationsOn, animSpeed, useScene } from '../runtime.ts';
import { Character } from './Character.tsx';
import { LabelLayout, LabelLayoutContext } from './labelLayout.ts';

/**
 * Keeps the crowd simulation in sync with the store and renders one <Character> per sim.
 * Characters stay mounted while they walk out of the door after being removed from the store.
 */
export function Characters() {
  const { crowd, variant, config } = useScene();
  const agents = useOfficeStore((s) => s.agents);
  const filters = useOfficeStore((s) => s.filters);
  const alwaysShowLabels = useOfficeStore((s) => s.settings.showLabels);
  const setAgentPositions = useOfficeStore((s) => s.setAgentPositions);
  const [, setVersion] = useState(0);
  const [labels] = useState(() => new LabelLayout());
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const posTick = useRef(0);
  /** Shared frustum rebuilt once per frame — Characters → Character/isInFrustum. */
  const frustumRef = useRef(new THREE.Frustum());
  const frustumScratch = useRef(new THREE.Matrix4());

  useEffect(() => {
    crowd.onListChange = () => setVersion((v) => v + 1);
    return () => {
      crowd.onListChange = null;
    };
  }, [crowd]);

  const visible = useMemo(() => Object.values(agents).filter((a) => variant === 'preview' || matchesFilters(a, filters)), [agents, filters, variant]);

  useEffect(() => {
    const keys = new Set(visible.map((a) => a.key));
    // Filtered out (still in the store): hide instantly. Removed from the store: walk out.
    for (const s of crowd.list()) if (!keys.has(s.key) && agents[s.key]) crowd.drop(s.key);
    crowd.sync(visible);
  }, [visible, agents, crowd]);

  // Simulation step runs before the characters read their poses (negative priority).
  // Also rebuild the shared camera frustum once here so Character does not.
  useFrame((_, delta) => {
    updateCameraFrustum(camera, frustumRef.current, frustumScratch.current);
    crowd.update(delta, { animate: animationsOn(), speed: animSpeed() });
  }, -1);

  // Label layout after characters moved (default priority, after the simulation step).
  useFrame((_, delta) => {
    const zoom = (camera as { zoom?: number }).zoom ?? 1;
    const base = (camera.userData.baseZoom as number | undefined) ?? zoom;
    labels.update(camera, size.width, size.height, zoom, base, Math.min(delta, 0.1));
    // Mini-map dots (~5 Hz).
    posTick.current += delta;
    if (posTick.current > 0.2) {
      posTick.current = 0;
      const next: Record<
        string,
        { x: number; z: number; name: string; activity?: string; stationId?: string | null; place?: string | null }
      > = {};
      for (const s of crowd.list()) {
        // Prefer live reservation, then spot id (desk/poi home seats often have res:null),
        // then homeRes / pending — never drop object identity while typing at a computer.
        const stationId = (() => {
          const res = s.spot?.res ?? s.pending?.res ?? null;
          if (res?.startsWith('poi:')) return res.slice(4);
          if (res?.startsWith('desk:')) return res;
          const sid = s.spot?.id ?? null;
          if (sid?.startsWith('desk:')) return sid;
          if (sid?.startsWith('poi:')) return sid.slice(4);
          if (s.homeRes?.startsWith('poi:')) return s.homeRes.slice(4);
          if (s.homeRes?.startsWith('desk:')) return s.homeRes;
          if (s.activity === 'type' || s.activity === 'laptop') {
            return s.deskIndex >= 0 ? `desk:${s.deskIndex}` : 'desk';
          }
          return null;
        })();
        next[s.key] = {
          x: s.x,
          z: s.z,
          name: (s.data as { name?: string })?.name ?? s.key,
          activity: s.activity,
          stationId,
          place: null,
        };
      }
      setAgentPositions(next);
    }
  });

  return (
    <LabelLayoutContext.Provider value={labels}>
      <group name="characters">
        {crowd.list().map((sim) => (
          <Character
            key={sim.key}
            sim={sim}
            agent={agents[sim.key] ?? sim.data}
            alwaysShowLabels={alwaysShowLabels}
            shadows={config.shadows}
            frustum={frustumRef.current}
          />
        ))}
      </group>
    </LabelLayoutContext.Provider>
  );
}
