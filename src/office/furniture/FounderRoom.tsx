/**
 * Matthew's founder room — executive office bump with named desk centerpiece.
 * Relayed founder messages visually originate from this desk in the 3D scene.
 */
import { useMemo } from 'react';
import * as THREE from 'three';
import { useOfficeStore } from '../../state/store.ts';
import { FOUNDER_ROOM, WALL } from '../layout.ts';
import { PALETTE } from '../materials.ts';

function wallSegments(
  spanFrom: number,
  spanTo: number,
  openings: ReadonlyArray<{ from: number; to: number; bottom: number; top: number }>,
  H: number,
): Array<{ from: number; to: number; bottom: number; top: number }> {
  const sorted = [...openings].sort((a, b) => a.from - b.from);
  const segs: Array<{ from: number; to: number; bottom: number; top: number }> = [];
  let cursor = spanFrom;
  for (const o of sorted) {
    if (o.from > cursor) segs.push({ from: cursor, to: o.from, bottom: 0, top: H });
    if (o.bottom > 0) segs.push({ from: o.from, to: o.to, bottom: 0, top: o.bottom });
    if (o.top < H) segs.push({ from: o.from, to: o.to, bottom: o.top, top: H });
    cursor = Math.max(cursor, o.to);
  }
  if (cursor < spanTo) segs.push({ from: cursor, to: spanTo, bottom: 0, top: H });
  return segs;
}

function useMat(color: string, opts: { roughness?: number; metalness?: number } = {}) {
  const { roughness = 0.8, metalness = 0 } = opts;
  return useMemo(
    () => new THREE.MeshStandardMaterial({ color, roughness, metalness }),
    [color, roughness, metalness],
  );
}

export function FounderRoom() {
  const room = FOUNDER_ROOM.room;
  const door = FOUNDER_ROOM.door;
  const desk = FOUNDER_ROOM.desk;
  const H = WALL.height;
  const T = WALL.thickness;
  const cx = (room.minX + room.maxX) / 2;
  const cz = (room.minZ + room.maxZ) / 2;
  const rw = room.maxX - room.minX;
  const rd = room.maxZ - room.minZ;

  const wallMat = useMat(PALETTE.wall, { roughness: 0.88 });
  const accent = useMat('#2c3530', { roughness: 0.75 });
  const floorMat = useMat(PALETTE.floorWood, { roughness: 0.65 });
  const deskMat = useMat(PALETTE.walnut, { roughness: 0.45, metalness: 0.08 });
  const deskTop = useMat('#3a2f24', { roughness: 0.35, metalness: 0.12 });
  // Avoid MeshPhysicalMaterial transmission — it can black out the whole scene without an env map.
  const glass = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#9ec4b8',
        transparent: true,
        opacity: 0.35,
        roughness: 0.2,
        metalness: 0.05,
        depthWrite: false,
      }),
    [],
  );
  const glow = useMat('#f2e6b8', { roughness: 0.4 });
  const rug = useMat('#4a5c52', { roughness: 0.95 });
  const plate = useMat('#2a322c', { roughness: 0.55, metalness: 0.2 });
  const plateEdge = useMat('#e8c547', { roughness: 0.4, metalness: 0.35 });

  const founderSpeaking = useOfficeStore((s) =>
    Boolean(s.speechByKey['ollama:pool-ceo'] || s.speechByKey['matthew']),
  );

  return (
    <group name="founder-room">
      <mesh position={[cx, -0.02, cz]} material={floorMat} receiveShadow>
        <boxGeometry args={[rw, 0.04, rd]} />
      </mesh>
      <mesh position={[FOUNDER_ROOM.rug.x, 0.01, FOUNDER_ROOM.rug.z]} material={rug} receiveShadow>
        <boxGeometry args={[FOUNDER_ROOM.rug.w, 0.02, FOUNDER_ROOM.rug.d]} />
      </mesh>

      {/* Rear wall */}
      {wallSegments(room.minX, room.maxX, FOUNDER_ROOM.windows.filter((w) => w.wall === 'rear'), H).map((seg, i) => (
        <mesh
          key={`rear-${i}`}
          position={[(seg.from + seg.to) / 2, (seg.bottom + seg.top) / 2, room.minZ - T / 2]}
          material={i % 3 === 0 ? accent : wallMat}
          castShadow
          receiveShadow
        >
          <boxGeometry args={[seg.to - seg.from, seg.top - seg.bottom, T]} />
        </mesh>
      ))}
      {/* Side walls — depth = rd so front face sits on main wall exterior (room.maxZ). */}
      <mesh position={[room.minX - T / 2, H / 2, cz]} material={wallMat} castShadow receiveShadow>
        <boxGeometry args={[T, H, rd]} />
      </mesh>
      <mesh position={[room.maxX + T / 2, H / 2, cz]} material={wallMat} castShadow receiveShadow>
        <boxGeometry args={[T, H, rd]} />
      </mesh>

      {/* Interior glass onto main floor */}
      {FOUNDER_ROOM.windows
        .filter((w) => w.wall === 'front')
        .map((w, i) => (
          <mesh
            key={`fg-${i}`}
            position={[(w.from + w.to) / 2, (w.bottom + w.top) / 2, room.maxZ - 0.04]}
            material={glass}
          >
            <boxGeometry args={[w.to - w.from, w.top - w.bottom, 0.04]} />
          </mesh>
        ))}

      {/* Soft lights */}
      <mesh position={[cx, H - 0.1, cz]} material={glow}>
        <boxGeometry args={[rw * 0.5, 0.04, 0.35]} />
      </mesh>
      <pointLight position={[cx, 2.4, cz]} intensity={founderSpeaking ? 1.35 : 0.85} distance={7} color="#fff4d8" />

      {/* Desk centerpiece */}
      <group position={[desk.x, 0, desk.z]} rotation={[0, desk.yaw, 0]}>
        <mesh position={[0, desk.h / 2, 0]} material={deskMat} castShadow receiveShadow>
          <boxGeometry args={[desk.w, desk.h, desk.d]} />
        </mesh>
        <mesh position={[0, desk.h + 0.02, 0]} material={deskTop} castShadow>
          <boxGeometry args={[desk.w + 0.06, 0.04, desk.d + 0.06]} />
        </mesh>
        <mesh position={[0, desk.h + 0.06, desk.d / 2 - 0.08]} material={deskTop}>
          <boxGeometry args={[desk.w * 0.55, 0.03, 0.08]} />
        </mesh>
        {/* 3D nameplate (no drei Html — Html overlays were covering the whole scene) */}
        <mesh position={[0, desk.h + 0.14, desk.d / 2 + 0.01]} material={plateEdge}>
          <boxGeometry args={[1.15, 0.14, 0.04]} />
        </mesh>
        <mesh position={[0, desk.h + 0.14, desk.d / 2 + 0.03]} material={plate}>
          <boxGeometry args={[1.08, 0.1, 0.03]} />
        </mesh>
        {founderSpeaking && (
          <pointLight position={[0, desk.h + 0.4, 0]} intensity={0.8} distance={3} color="#e8c547" />
        )}
      </group>

      {/* Chair */}
      <mesh position={[FOUNDER_ROOM.chair.x, 0.42, FOUNDER_ROOM.chair.z]} material={accent} castShadow>
        <boxGeometry args={[0.55, 0.84, 0.55]} />
      </mesh>
      {/* Door casing */}
      <mesh position={[door.x - door.width / 2 - 0.05, door.height / 2, door.z + 0.06]} material={deskMat}>
        <boxGeometry args={[0.1, door.height + 0.1, 0.12]} />
      </mesh>
      <mesh position={[door.x + door.width / 2 + 0.05, door.height / 2, door.z + 0.06]} material={deskMat}>
        <boxGeometry args={[0.1, door.height + 0.1, 0.12]} />
      </mesh>
    </group>
  );
}
