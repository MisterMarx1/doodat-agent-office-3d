/**
 * Notification-style whisper glyph above an agent's head.
 * Distinct from the Founder crown — small disc + chevron "wisp" mark, soft bob.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { animationsOn, animSpeed } from '../runtime.ts';

interface Props {
  /** Local Y of the badge pivot (above the head). */
  y?: number;
  /** Horizontal offset so it clears the leader crown when both show. */
  x?: number;
  /** When false, hide (unread cleared). */
  active?: boolean;
  color?: string;
}

export function WhisperBadge({ y = 1.72, x = 0.22, active = true, color = '#ffd166' }: Props) {
  const group = useRef<THREE.Group>(null);
  const disc = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.28,
        metalness: 0.15,
        roughness: 0.45,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      }),
    [color],
  );
  const mark = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#1d201e',
        toneMapped: false,
        depthWrite: false,
      }),
    [],
  );

  useFrame((_, delta) => {
    const g = group.current;
    if (!g) return;
    g.visible = active;
    if (!active) return;
    const t = performance.now() * 0.001 * (animationsOn() ? animSpeed() : 0);
    g.position.y = y + Math.sin(t * 2.8) * 0.03;
    g.rotation.y += delta * 0.35 * (animationsOn() ? animSpeed() : 0);
  });

  return (
    <group ref={group} position={[x, y, 0]} name="whisper-badge" visible={active}>
      {/* Flat notification disc (not a crown). */}
      <mesh material={disc} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.09, 0.09, 0.035, 20]} />
      </mesh>
      {/* Small raised pip — unread dot. */}
      <mesh material={disc} position={[0.055, 0.05, 0.04]}>
        <sphereGeometry args={[0.028, 10, 10]} />
      </mesh>
      {/* Three short bars = whisper / private marks. */}
      <mesh material={mark} position={[0, 0.028, 0.01]} rotation={[0.15, 0, 0]}>
        <boxGeometry args={[0.07, 0.012, 0.012]} />
      </mesh>
      <mesh material={mark} position={[0, 0.01, 0.01]} rotation={[0.15, 0, 0]}>
        <boxGeometry args={[0.055, 0.012, 0.012]} />
      </mesh>
      <mesh material={mark} position={[0, -0.008, 0.01]} rotation={[0.15, 0, 0]}>
        <boxGeometry args={[0.04, 0.012, 0.012]} />
      </mesh>
    </group>
  );
}
