/**
 * Uplift room — large inviting wing for critical Watch Officer alerts.
 * CoS convenes executives here for constructive problem-solving.
 */
import { useMemo } from 'react';
import * as THREE from 'three';
import { useOfficeStore } from '../../state/store.ts';
import { UPLIFT_ROOM, WALL } from '../layout.ts';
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

function useMat(color: string, opts: { roughness?: number } = {}) {
  return useMemo(() => new THREE.MeshStandardMaterial({ color, roughness: opts.roughness ?? 0.82 }), [color, opts.roughness]);
}

export function UpliftRoom() {
  const room = UPLIFT_ROOM.room;
  const door = UPLIFT_ROOM.door;
  const table = UPLIFT_ROOM.table;
  const H = WALL.height;
  const T = WALL.thickness;
  const cx = (room.minX + room.maxX) / 2;
  const cz = (room.minZ + room.maxZ) / 2;
  const rw = room.maxX - room.minX;
  const rd = room.maxZ - room.minZ;

  const active = useOfficeStore((s) => Boolean(s.upliftRoom?.active));

  const wallMat = useMat(PALETTE.wallSage, { roughness: 0.86 });
  const floorMat = useMat(PALETTE.floorWood, { roughness: 0.7 });
  const tableMat = useMat(PALETTE.walnut, { roughness: 0.5 });
  const rug = useMat('#5a6e62', { roughness: 0.95 });
  const glow = useMat(active ? '#d8f5c8' : '#f0ead0', { roughness: 0.4 });
  const glass = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#9ec4b8',
        transparent: true,
        opacity: 0.35,
        roughness: 0.22,
        metalness: 0.05,
        depthWrite: false,
      }),
    [],
  );
  const signMat = useMat(active ? '#2a3a28' : '#2a322c', { roughness: 0.6 });
  const signEdge = useMat(active ? '#77dd77' : '#858d85', { roughness: 0.45 });

  return (
    <group name="uplift-room">
      <mesh position={[cx, -0.02, cz]} material={floorMat} receiveShadow>
        <boxGeometry args={[rw, 0.04, rd]} />
      </mesh>
      <mesh position={[UPLIFT_ROOM.rug.x, 0.015, UPLIFT_ROOM.rug.z]} material={rug} receiveShadow>
        <boxGeometry args={[UPLIFT_ROOM.rug.w, 0.02, UPLIFT_ROOM.rug.d]} />
      </mesh>

      {wallSegments(room.minX, room.maxX, UPLIFT_ROOM.windows.filter((w) => w.wall === 'rear'), H).map((seg, i) => (
        <mesh
          key={`ur-${i}`}
          position={[(seg.from + seg.to) / 2, (seg.bottom + seg.top) / 2, room.minZ - T / 2]}
          material={wallMat}
          castShadow
          receiveShadow
        >
          <boxGeometry args={[seg.to - seg.from, seg.top - seg.bottom, T]} />
        </mesh>
      ))}
      {/* Side wall flush to main back-wall exterior (room.maxZ), not interior. */}
      <mesh position={[room.minX - T / 2, H / 2, cz]} material={wallMat} castShadow receiveShadow>
        <boxGeometry args={[T, H, rd]} />
      </mesh>
      {wallSegments(room.minZ, room.maxZ, UPLIFT_ROOM.windows.filter((w) => w.wall === 'right'), H).map((seg, i) => (
        <mesh
          key={`us-${i}`}
          position={[room.maxX + T / 2, (seg.bottom + seg.top) / 2, (seg.from + seg.to) / 2]}
          material={wallMat}
          castShadow
          receiveShadow
        >
          <boxGeometry args={[T, seg.top - seg.bottom, seg.to - seg.from]} />
        </mesh>
      ))}

      {UPLIFT_ROOM.windows.map((w, i) => {
        const isRear = w.wall === 'rear';
        return (
          <mesh
            key={`uw-${i}`}
            position={
              isRear
                ? [(w.from + w.to) / 2, (w.bottom + w.top) / 2, room.minZ - T / 2]
                : [room.maxX + T / 2, (w.bottom + w.top) / 2, (w.from + w.to) / 2]
            }
            material={glass}
          >
            <boxGeometry
              args={isRear ? [w.to - w.from, w.top - w.bottom, 0.04] : [0.04, w.top - w.bottom, w.to - w.from]}
            />
          </mesh>
        );
      })}

      <mesh position={[cx, H - 0.08, cz]} material={glow}>
        <boxGeometry args={[rw * 0.65, 0.05, 0.4]} />
      </mesh>
      <pointLight position={[cx, 2.5, cz]} intensity={active ? 1.6 : 0.9} distance={9} color={active ? '#e8ffd8' : '#fff6e0'} />

      <mesh position={[table.x, table.h / 2, table.z]} material={tableMat} castShadow receiveShadow>
        <boxGeometry args={[table.w, table.h, table.d]} />
      </mesh>
      {UPLIFT_ROOM.seats.map((s, i) => (
        <mesh key={i} position={[s.x, 0.38, s.z]} material={wallMat} castShadow>
          <boxGeometry args={[0.48, 0.76, 0.48]} />
        </mesh>
      ))}

      {/* Door lintel sign — mesh only (no Html overlay) */}
      <mesh position={[door.x, door.height + 0.18, door.z + 0.08]} material={signEdge}>
        <boxGeometry args={[1.1, 0.16, 0.05]} />
      </mesh>
      <mesh position={[door.x, door.height + 0.18, door.z + 0.1]} material={signMat}>
        <boxGeometry args={[1.0, 0.12, 0.04]} />
      </mesh>

      <mesh position={[door.x - door.width / 2 - 0.06, door.height / 2, door.z + 0.06]} material={tableMat}>
        <boxGeometry args={[0.1, door.height + 0.12, 0.12]} />
      </mesh>
      <mesh position={[door.x + door.width / 2 + 0.06, door.height / 2, door.z + 0.06]} material={tableMat}>
        <boxGeometry args={[0.1, door.height + 0.12, 0.12]} />
      </mesh>
    </group>
  );
}
