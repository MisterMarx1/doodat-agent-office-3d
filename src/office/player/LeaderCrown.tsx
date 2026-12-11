/**
 * WoW-style party/raid leader crown — gold band + jewelled spikes.
 * Mounted above Matthew's Founder & CEO character (not the ghost).
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { animationsOn, animSpeed } from '../runtime.ts';

interface Props {
  /** Local Y of the crown pivot (above the head). */
  y?: number;
  color?: string;
}

export function LeaderCrown({ y = 1.62, color = '#e8c547' }: Props) {
  const group = useRef<THREE.Group>(null);
  const mat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.45,
        metalness: 0.65,
        roughness: 0.28,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      }),
    [color],
  );
  const jewel = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#77dd77',
        emissive: '#3a9a3a',
        emissiveIntensity: 0.5,
        metalness: 0.2,
        roughness: 0.35,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      }),
    [],
  );

  useFrame((_, delta) => {
    const g = group.current;
    if (!g) return;
    const t = performance.now() * 0.001 * (animationsOn() ? animSpeed() : 0);
    g.position.y = y + Math.sin(t * 2.2) * 0.045;
    g.rotation.y += delta * 0.55 * (animationsOn() ? animSpeed() : 0);
  });

  const spikes = [0, 1, 2, 3, 4] as const;
  return (
    <group ref={group} position={[0, y, 0]} name="leader-crown">
      <mesh material={mat} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.16, 0.035, 8, 24]} />
      </mesh>
      {spikes.map((i) => {
        const a = (i / spikes.length) * Math.PI * 2;
        return (
          <group key={i} position={[Math.sin(a) * 0.14, 0.02, Math.cos(a) * 0.14]} rotation={[0, a, 0]}>
            <mesh material={mat} position={[0, 0.1, 0]}>
              <coneGeometry args={[0.045, 0.16, 4]} />
            </mesh>
            <mesh material={jewel} position={[0, 0.18, 0]}>
              <octahedronGeometry args={[0.028, 0]} />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}
