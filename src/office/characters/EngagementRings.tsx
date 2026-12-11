/**
 * Cascading circular expansion under an engaged agent, plus a matching ring
 * under the object/station they're using.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { animationsOn, animSpeed } from '../runtime.ts';

interface Props {
  active: boolean;
  /** Optional second ring at the interacted object. */
  objectX?: number;
  objectZ?: number;
  color?: string;
}

function RingBurst({
  active,
  color,
  y = 0.03,
}: {
  active: boolean;
  color: string;
  y?: number;
}) {
  const group = useRef<THREE.Group>(null);
  const mats = useMemo(() => {
    return [0, 1, 2].map(
      () =>
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          toneMapped: false,
        }),
    );
  }, [color]);

  useFrame((_, delta) => {
    const g = group.current;
    if (!g) return;
    if (!active || !animationsOn()) {
      for (const m of mats) m.opacity = 0;
      return;
    }
    const t = performance.now() * 0.001 * animSpeed();
    g.children.forEach((child, i) => {
      const mesh = child as THREE.Mesh;
      const phase = (t * 0.55 + i * 0.33) % 1;
      const scale = 0.35 + phase * 1.6;
      mesh.scale.set(scale, scale, scale);
      mats[i]!.opacity = (1 - phase) * 0.45;
    });
  });

  return (
    <group ref={group} position={[0, y, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      {mats.map((m, i) => (
        <mesh key={i} material={m}>
          <ringGeometry args={[0.42, 0.5, 48]} />
        </mesh>
      ))}
    </group>
  );
}

export function EngagementRings({ active, objectX, objectZ, color = '#77dd77' }: Props) {
  if (!active && objectX === undefined) return null;
  return (
    <>
      <RingBurst active={active} color={color} />
      {objectX !== undefined && objectZ !== undefined ? (
        <group position={[objectX, 0, objectZ]}>
          <RingBurst active={active} color={color} y={0.035} />
        </group>
      ) : null}
    </>
  );
}
