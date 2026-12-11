/**
 * Main entrance elevator — sliding doors, lit cab, wall clock stays above (WallDecor).
 * Opens when agents enter/exit near the left-wall shaft.
 */
import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { DOOR, LEFT_WALL } from '../layout.ts';
import { PALETTE } from '../materials.ts';
import { animationsOn, animSpeed, useScene } from '../runtime.ts';
import { damp } from '../util/random.ts';

export function Elevator() {
  const { crowd } = useScene();
  const left = useRef<THREE.Mesh>(null);
  const right = useRef<THREE.Mesh>(null);
  const open = useRef(0);
  const doorFrom = DOOR.z - DOOR.width / 2;
  const leafW = (DOOR.width - 0.08) / 2;
  const h = DOOR.height - 0.04;

  useFrame((_, delta) => {
    let near = false;
    for (const s of crowd.list()) {
      if (s.phase === 'entering' || s.phase === 'exiting') {
        if (s.phase === 'entering' && s.spawnDelay > 0.4) continue;
        near = true;
        break;
      }
      const dx = s.x - DOOR.spawn.x;
      const dz = s.z - DOOR.spawn.z;
      if (dx * dx + dz * dz < 1.35 * 1.35 && (s.phase === 'walking' || s.phase === 'idle')) {
        near = true;
        break;
      }
    }
    const target = near ? 1 : 0;
    open.current = animationsOn() ? damp(open.current, target, 5.5, Math.min(delta, 0.1) * animSpeed()) : target;
    const slide = open.current * (leafW + 0.02);
    if (left.current) left.current.position.z = leafW / 2 - slide;
    if (right.current) right.current.position.z = leafW * 1.5 + slide;
  });

  const shaftX = LEFT_WALL.x - 0.04;
  return (
    <group name="elevator" position={[shaftX, 0, doorFrom]}>
      {/* Cab back + floor + ceiling */}
      <mesh position={[-0.55, h / 2, DOOR.width / 2]} castShadow receiveShadow>
        <boxGeometry args={[0.08, h, DOOR.width + 0.1]} />
        <meshStandardMaterial color="#2a2e2a" roughness={0.55} metalness={0.35} />
      </mesh>
      <mesh position={[-0.28, 0.03, DOOR.width / 2]} receiveShadow>
        <boxGeometry args={[0.55, 0.06, DOOR.width + 0.05]} />
        <meshStandardMaterial color="#3d4440" roughness={0.4} metalness={0.5} />
      </mesh>
      <mesh position={[-0.28, h - 0.04, DOOR.width / 2]}>
        <boxGeometry args={[0.55, 0.05, DOOR.width + 0.05]} />
        <meshStandardMaterial color="#1f2320" roughness={0.5} />
      </mesh>
      {/* Cab light */}
      <mesh position={[-0.28, h - 0.08, DOOR.width / 2]}>
        <boxGeometry args={[0.35, 0.02, DOOR.width * 0.55]} />
        <meshStandardMaterial color="#f5f0d8" emissive="#f5e8b0" emissiveIntensity={0.85} toneMapped={false} />
      </mesh>
      {/* Frame */}
      <mesh position={[0.02, h / 2, -0.04]}>
        <boxGeometry args={[0.1, h + 0.12, 0.08]} />
        <meshStandardMaterial color={PALETTE.chrome} roughness={0.3} metalness={0.75} />
      </mesh>
      <mesh position={[0.02, h / 2, DOOR.width + 0.04]}>
        <boxGeometry args={[0.1, h + 0.12, 0.08]} />
        <meshStandardMaterial color={PALETTE.chrome} roughness={0.3} metalness={0.75} />
      </mesh>
      <mesh position={[0.02, h + 0.04, DOOR.width / 2]}>
        <boxGeometry args={[0.1, 0.1, DOOR.width + 0.16]} />
        <meshStandardMaterial color={PALETTE.chrome} roughness={0.3} metalness={0.75} />
      </mesh>
      {/* Sliding doors */}
      <mesh ref={left} position={[0.04, h / 2, leafW / 2]} castShadow>
        <boxGeometry args={[0.05, h, leafW]} />
        <meshStandardMaterial color="#c5cbc4" roughness={0.35} metalness={0.55} />
      </mesh>
      <mesh ref={right} position={[0.04, h / 2, leafW * 1.5]} castShadow>
        <boxGeometry args={[0.05, h, leafW]} />
        <meshStandardMaterial color="#c5cbc4" roughness={0.35} metalness={0.55} />
      </mesh>
      {/* Call panel */}
      <mesh position={[0.08, 1.15, DOOR.width + 0.22]}>
        <boxGeometry args={[0.04, 0.28, 0.14]} />
        <meshStandardMaterial color="#1a1c1a" roughness={0.4} metalness={0.4} />
      </mesh>
      <mesh position={[0.11, 1.2, DOOR.width + 0.22]}>
        <circleGeometry args={[0.025, 12]} />
        <meshStandardMaterial color="#77dd77" emissive="#55aa55" emissiveIntensity={0.9} toneMapped={false} />
      </mesh>
    </group>
  );
}

/** @deprecated Prefer Elevator — hinged door replaced by elevator entrance. */
export function Door() {
  return <Elevator />;
}
