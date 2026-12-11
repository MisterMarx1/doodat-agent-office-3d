/**
 * Matthew's player ghost — translucent click-to-walk only (no autonomous wander).
 * Collision: every step is clamped to the nav grid (furniture + walls); slides along edges.
 * Soft-avoids living agents. Floor clicks set destination + spark/path feedback.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { useOfficeStore } from '../../state/store.ts';
import { AGENT_RADIUS, DOOR, type Vec2 } from '../layout.ts';
import { findPath } from '../nav/astar.ts';
import { getNavGrid, type NavGrid } from '../nav/index.ts';
import { animationsOn, animSpeed, useScene } from '../runtime.ts';

const SPEED = 2.2;
const AGENT_SOFT = AGENT_RADIUS * 2.4;

/** Apply a move that never enters blocked cells — slide on axes when the diagonal is blocked. */
function moveWalkable(grid: NavGrid, p: { x: number; z: number }, nx: number, nz: number): void {
  if (grid.isWalkable(nx, nz)) {
    p.x = nx;
    p.z = nz;
    return;
  }
  if (grid.isWalkable(nx, p.z)) {
    p.x = nx;
    return;
  }
  if (grid.isWalkable(p.x, nz)) {
    p.z = nz;
  }
}

function ensureOnNav(grid: NavGrid, p: { x: number; z: number }): void {
  if (grid.isWalkable(p.x, p.z)) return;
  const free = grid.nearestFree(p.x, p.z, 6);
  if (free) {
    p.x = free.x;
    p.z = free.z;
  }
}

export function GhostPlayer() {
  const { crowd } = useScene();
  const setGhost = useOfficeStore((s) => s.setGhost);
  const setGhostTarget = useOfficeStore((s) => s.setGhostTarget);
  const setGhostPath = useOfficeStore((s) => s.setGhostPath);
  const noteGhostNear = useOfficeStore((s) => s.noteGhostNearAgent);
  const ghost = useOfficeStore((s) => s.ghost);

  const root = useRef<THREE.Group>(null);
  const pathRef = useRef<Array<{ x: number; z: number }>>([]);
  const pos = useRef({ x: ghost.x, z: ghost.z, yaw: ghost.yaw });
  const nearCooldown = useRef<Record<string, number>>({});
  const pathPublishAt = useRef(0);

  const publishPath = (force = false) => {
    const now = performance.now();
    if (!force && now - pathPublishAt.current < 80) return;
    pathPublishAt.current = now;
    const remaining = pathRef.current;
    if (!remaining.length) {
      setGhostPath([]);
      return;
    }
    setGhostPath([{ x: pos.current.x, z: pos.current.z }, ...remaining]);
  };

  const bodyMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#c8e8ff',
        transparent: true,
        opacity: 0.38,
        roughness: 0.35,
        metalness: 0.1,
        depthWrite: false,
      }),
    [],
  );
  const rimMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#e8c547',
        transparent: true,
        opacity: 0.55,
        emissive: '#e8c547',
        emissiveIntensity: 0.35,
        depthWrite: false,
      }),
    [],
  );

  const startPath = (to: Vec2) => {
    const grid = getNavGrid();
    const from = { x: pos.current.x, z: pos.current.z };
    ensureOnNav(grid, from);
    pos.current.x = from.x;
    pos.current.z = from.z;
    const result = findPath(grid, from, to);
    if (!result) {
      setGhostTarget(null);
      return false;
    }
    pathRef.current = result.points.filter((pt) => {
      for (const s of crowd.list()) {
        if (Math.hypot(s.x - pt.x, s.z - pt.z) < AGENT_SOFT * 0.85) return false;
      }
      return grid.isWalkable(pt.x, pt.z);
    });
    if (!pathRef.current.length) {
      setGhostTarget(null);
      setGhostPath([]);
      return false;
    }
    publishPath(true);
    return true;
  };

  // Keep store in sync for mini-map / banter.
  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05) * (animationsOn() ? animSpeed() : 1);
    const p = pos.current;
    const path = pathRef.current;
    const grid = getNavGrid();
    ensureOnNav(grid, p);

    // Soft avoid agents — pause if about to clip through someone.
    let blocked = false;
    for (const s of crowd.list()) {
      const dx = s.x - p.x;
      const dz = s.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist < AGENT_SOFT && path.length) {
        const next = path[0]!;
        const toAgent = (next.x - p.x) * dx + (next.z - p.z) * dz;
        if (toAgent > 0) blocked = true;
      }
      if (dist < 2.4) {
        const now = performance.now();
        if ((nearCooldown.current[s.key] ?? 0) < now) {
          nearCooldown.current[s.key] = now + 12_000;
          noteGhostNear(s.key, s.data?.name ?? 'Agent');
        }
      }
    }

    if (!blocked && path.length) {
      const next = path[0]!;
      const dx = next.x - p.x;
      const dz = next.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.1) {
        path.shift();
        publishPath(true);
        if (!path.length) {
          setGhostTarget(null);
          setGhostPath([]);
        }
      } else {
        const step = Math.min(dist, SPEED * dt);
        const nx = p.x + (dx / dist) * step;
        const nz = p.z + (dz / dist) * step;
        const before = { x: p.x, z: p.z };
        moveWalkable(grid, p, nx, nz);
        // Stuck against furniture: drop this waypoint and repath later.
        if (Math.hypot(p.x - before.x, p.z - before.z) < step * 0.05) {
          path.shift();
          publishPath(true);
        } else {
          const wantYaw = Math.atan2(p.x - before.x || dx, p.z - before.z || dz);
          let dy = wantYaw - p.yaw;
          while (dy > Math.PI) dy -= Math.PI * 2;
          while (dy < -Math.PI) dy += Math.PI * 2;
          p.yaw += dy * Math.min(1, 10 * dt);
          publishPath();
        }
      }
    }

    if (root.current) {
      root.current.position.set(p.x, 0, p.z);
      root.current.rotation.y = p.yaw;
    }
    const moving = path.length > 0;
    const prev = useOfficeStore.getState().ghost;
    if (
      Math.hypot(prev.x - p.x, prev.z - p.z) > 0.04 ||
      Math.abs(prev.yaw - p.yaw) > 0.08 ||
      prev.moving !== moving
    ) {
      setGhost({ x: p.x, z: p.z, yaw: p.yaw, moving });
    }
  });

  // Floor-click destinations only — ghost stays put until Matthew clicks.
  useEffect(() => {
    const unsub = useOfficeStore.subscribe((s, prev) => {
      const t = s.ghostTarget;
      if (!t || (prev.ghostTarget && prev.ghostTarget.x === t.x && prev.ghostTarget.z === t.z)) return;
      if (!startPath(t)) setGhostTarget(null);
    });
    const grid = getNavGrid();
    ensureOnNav(grid, pos.current);
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- startPath closes over crowd/setGhostTarget
  }, [crowd, setGhostTarget]);

  return (
    <group ref={root} position={[ghost.x, 0, ghost.z]} name="matthew-ghost">
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]} material={rimMat}>
        <circleGeometry args={[0.35, 24]} />
      </mesh>
      <mesh position={[0.09, 0.35, 0]} material={bodyMat} castShadow={false}>
        <capsuleGeometry args={[0.08, 0.35, 4, 8]} />
      </mesh>
      <mesh position={[-0.09, 0.35, 0]} material={bodyMat} castShadow={false}>
        <capsuleGeometry args={[0.08, 0.35, 4, 8]} />
      </mesh>
      <mesh position={[0, 0.95, 0]} material={bodyMat} castShadow={false}>
        <capsuleGeometry args={[0.22, 0.45, 4, 10]} />
      </mesh>
      <mesh position={[0, 1.55, 0]} material={bodyMat} castShadow={false}>
        <sphereGeometry args={[0.2, 16, 12]} />
      </mesh>
      <mesh position={[0, 1.78, 0]} material={rimMat} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.28, 0.025, 8, 24]} />
      </mesh>
    </group>
  );
}

/** Floor click → ghost walk target (RuneScape-style) + click spark. */
export function useGhostFloorClick() {
  const setGhostTarget = useOfficeStore((s) => s.setGhostTarget);
  const setGhostClickSpark = useOfficeStore((s) => s.setGhostClickSpark);
  const select = useOfficeStore((s) => s.select);
  return (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 6) return;
    e.stopPropagation();
    const p = e.point;
    const grid = getNavGrid();
    const to = grid.isWalkable(p.x, p.z) ? { x: p.x, z: p.z } : grid.nearestFree(p.x, p.z, 2.5);
    if (!to) return;
    setGhostClickSpark({ x: to.x, z: to.z, at: Date.now() });
    setGhostTarget(to);
    select(null);
  };
}

export const GHOST_SPAWN = { x: DOOR.spawn.x + 1.2, z: DOOR.spawn.z } as const;
