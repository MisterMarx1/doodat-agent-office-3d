/**
 * Hot-standby Chief of Staff rec room — full lounge bump behind the back wall.
 * Same material language as the main office (PALETTE woods / walls / graphite frames),
 * real windows with sky panels, quality props, numbered ball-cap standbys,
 * and teleport-in/out on failover.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text } from '@react-three/drei';
import * as THREE from 'three';
import { COS_REC_ROOM, WALL } from '../layout.ts';
import { BRAND, PALETTE } from '../materials.ts';
import { canvasTexture, skyTexture } from '../textures.ts';
import { useOfficeStore } from '../../state/store.ts';
import {
  ARM_LEN,
  charGeo,
  HEAD_OFFSET,
  HEAD_R,
  HIP_Y,
  LEG_X,
  NECK_Y,
  SHOULDER_X,
  SHOULDER_Y,
} from '../characters/geometry.ts';
import { lookFor } from '../characters/look.ts';

type StandbyVisual = (typeof COS_REC_ROOM.standbys)[number];

interface WallSeg {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
}

/** Split a wall run into solid rectangles around window openings. */
function wallSegments(
  from: number,
  to: number,
  openings: ReadonlyArray<{ from: number; to: number; bottom: number; top: number }>,
  height: number,
): WallSeg[] {
  const out: WallSeg[] = [];
  let cursor = from;
  for (const o of [...openings].sort((a, b) => a.from - b.from)) {
    if (o.from > cursor) out.push({ u0: cursor, u1: o.from, y0: 0, y1: height });
    if (o.bottom > 0) out.push({ u0: o.from, u1: o.to, y0: 0, y1: o.bottom });
    if (o.top < height) out.push({ u0: o.from, u1: o.to, y0: o.top, y1: height });
    cursor = o.to;
  }
  if (cursor < to) out.push({ u0: cursor, u1: to, y0: 0, y1: height });
  return out;
}

function useMat(color: string, opts: { roughness?: number; metalness?: number; emissive?: string; emissiveIntensity?: number } = {}) {
  return useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color,
        roughness: opts.roughness ?? 0.7,
        metalness: opts.metalness ?? 0,
        emissive: opts.emissive ?? '#000000',
        emissiveIntensity: opts.emissiveIntensity ?? 0,
      }),
    [color, opts.roughness, opts.metalness, opts.emissive, opts.emissiveIntensity],
  );
}

/** Digit texture for the ball-cap face — avoids drei Text sinking into the crown mesh. */
function capNumberTexture(number: 1 | 2 | 3): THREE.CanvasTexture {
  return canvasTexture(
    `cos-cap-num-${number}`,
    128,
    128,
    (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      ctx.font = `900 92px "JetBrains Mono", ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#0b1220';
      ctx.lineWidth = 14;
      ctx.strokeText(String(number), w / 2, h / 2 + 4);
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(String(number), w / 2, h / 2 + 4);
    },
    { text: true },
  );
}

/**
 * Numbered ball cap. Cause of missing digits: the old `<Text>` sat at z=0.12
 * inside the crown hemisphere (r=0.19), so depth testing hid the number.
 * Digits now live on a front-facing plane outside the crown with depthTest off.
 */
function NumberedBallCap({ number, color }: { number: 1 | 2 | 3; color: string }) {
  const hatMat = useMat(color, { roughness: 0.55 });
  const numMat = useMemo(() => {
    const map = capNumberTexture(number);
    return new THREE.MeshBasicMaterial({
      map,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
  }, [number]);
  useEffect(
    () => () => {
      numMat.map?.dispose();
      numMat.dispose();
    },
    [numMat],
  );
  return (
    <group position={[0, HEAD_OFFSET + 0.02, 0]} name={`ballcap-${number}`}>
      <mesh material={hatMat} rotation={[-0.32, 0, 0]} scale={1.06}>
        <sphereGeometry args={[HEAD_R + 0.02, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.55]} />
      </mesh>
      <mesh position={[0, 0.02, 0.2]} rotation={[0.3, 0, 0]} material={hatMat}>
        <boxGeometry args={[0.34, 0.025, 0.16]} />
      </mesh>
      {/* Outside the crown surface — was clipped at z=0.12 inside r≈0.19 */}
      <mesh position={[0, 0.1, 0.22]} rotation={[-0.2, 0, 0]} material={numMat} renderOrder={20}>
        <planeGeometry args={[0.2, 0.2]} />
      </mesh>
    </group>
  );
}

/** Same procedural face/body language as `Character`, with a numbered ball cap on top. */
function StandbyFigure({
  spot,
  active,
  teleportT,
}: {
  spot: StandbyVisual;
  active: boolean;
  teleportT: number;
}) {
  const group = useRef<THREE.Group>(null);
  const desk = COS_REC_ROOM.primaryDesk;
  const look = useMemo(() => lookFor(spot.id), [spot.id]);
  const g = charGeo();
  const shirtColor = active ? '#A78BFA' : '#8b7cc9';
  const shirt = useMat(shirtColor, { roughness: 0.75 });
  const pants = useMat(look.pants, { roughness: 0.85 });
  const skin = useMat(look.skin, { roughness: 0.6 });
  const dark = useMat('#1b1d1c', { roughness: 0.35 });
  const white = useMat('#ffffff', { roughness: 0.3 });
  const cheek = useMat('#f0968a', { roughness: 0.8 });
  const shoes = useMat(look.shoes, { roughness: 0.6 });
  const t0 = useRef(Math.random() * 10);
  const shown = useRef(Math.min(1, Math.max(0, teleportT)));
  const animations = useOfficeStore((s) => s.settings.animations);
  const headY = HEAD_OFFSET;
  // Match office Character scale so standbys read as the same crew.
  const scale = 1.32 * look.height;

  useFrame((_, dt) => {
    if (!group.current) return;
    t0.current += dt;
    const target = Math.min(1, Math.max(0, teleportT));
    if (!animations) {
      shown.current = target;
    } else {
      shown.current += (target - shown.current) * (1 - Math.exp(-dt * 2.6));
      if (Math.abs(shown.current - target) < 0.004) shown.current = target;
    }
    const t = shown.current;
    const x = spot.x + (desk.x - spot.x) * t;
    const z = spot.z + (desk.z - spot.z) * t;
    const bob = t < 0.05 ? Math.sin(t0.current * 1.6 + spot.hat.number) * 0.02 : 0;
    const y = Math.sin(t * Math.PI) * 1.55 + bob;
    group.current.position.set(x, y, z);
    group.current.rotation.y = spot.yaw + t * (desk.yaw - spot.yaw + 0.25);
    group.current.rotation.z = t > 0.02 && t < 0.98 ? Math.sin(t * Math.PI) * 0.18 : 0;
  });

  return (
    <group ref={group} name={spot.id} scale={scale}>
      <group position={[LEG_X, HIP_Y, 0]}>
        <mesh geometry={g.leg} material={pants} castShadow />
        <mesh geometry={g.sphere} material={shoes} position={[0, -0.33, 0.035]} scale={[0.075, 0.05, 0.11]} castShadow />
      </group>
      <group position={[-LEG_X, HIP_Y, 0]}>
        <mesh geometry={g.leg} material={pants} castShadow />
        <mesh geometry={g.sphere} material={shoes} position={[0, -0.33, 0.035]} scale={[0.075, 0.05, 0.11]} castShadow />
      </group>
      <group position={[0, 0.37, 0]}>
        <mesh geometry={g.torso} material={shirt} position={[0, 0.29, 0]} scale={[1, 1, 0.86]} castShadow />
        <mesh geometry={g.belt} material={pants} position={[0, 0.06, 0]} scale={[1, 1, 0.86]} />
        <mesh geometry={g.box} material={white} position={[0.09, 0.4, 0.176]} scale={[0.05, 0.065, 0.012]} />
      </group>
      <group position={[SHOULDER_X, SHOULDER_Y, 0]}>
        <mesh geometry={g.arm} material={shirt} castShadow />
        <mesh geometry={g.sphere} material={skin} position={[0, -ARM_LEN, 0]} scale={0.06} />
      </group>
      <group position={[-SHOULDER_X, SHOULDER_Y, 0]}>
        <mesh geometry={g.arm} material={shirt} castShadow />
        <mesh geometry={g.sphere} material={skin} position={[0, -ARM_LEN, 0]} scale={0.06} />
      </group>
      <group position={[0, NECK_Y, 0]}>
        <mesh geometry={g.head} material={skin} position={[0, headY, 0]} scale={[1, 0.95, 0.96]} castShadow />
        <group position={[0.09, headY + 0.035, HEAD_R * 0.93]}>
          <mesh geometry={g.sphere} material={dark} scale={[0.036, 0.05, 0.02]} />
          <mesh geometry={g.sphere} material={white} position={[0.011, 0.018, 0.016]} scale={0.011} />
        </group>
        <group position={[-0.09, headY + 0.035, HEAD_R * 0.93]}>
          <mesh geometry={g.sphere} material={dark} scale={[0.036, 0.05, 0.02]} />
          <mesh geometry={g.sphere} material={white} position={[0.011, 0.018, 0.016]} scale={0.011} />
        </group>
        <mesh geometry={g.sphere} material={cheek} position={[0.15, headY - 0.04, HEAD_R * 0.84]} scale={[0.04, 0.024, 0.012]} />
        <mesh geometry={g.sphere} material={cheek} position={[-0.15, headY - 0.04, HEAD_R * 0.84]} scale={[0.04, 0.024, 0.012]} />
        <mesh geometry={g.smile} material={dark} position={[0, headY - 0.06, HEAD_R * 0.95]} rotation={[0, 0, Math.PI]} />
        <NumberedBallCap number={spot.hat.number} color={spot.hat.color} />
      </group>
    </group>
  );
}

function RecWindow({
  wall,
  from,
  to,
  bottom,
  top,
  glass,
  sky,
  frame,
  sill,
}: {
  wall: 'rear' | 'left';
  from: number;
  to: number;
  bottom: number;
  top: number;
  glass: THREE.Material;
  sky: THREE.Material;
  frame: THREE.Material;
  sill: THREE.Material;
}) {
  const room = COS_REC_ROOM.room;
  const w = to - from;
  const h = top - bottom;
  const mid = (from + to) / 2;
  const y = (top + bottom) / 2;
  const T = WALL.thickness;
  const f = 0.06;

  if (wall === 'rear') {
    const z = room.minZ + T / 2;
    return (
      <group>
        <mesh position={[mid, y, z - 0.01]} material={glass} renderOrder={2}>
          <planeGeometry args={[w, h]} />
        </mesh>
        <mesh position={[mid, y - 0.25, z - 0.45]} material={sky}>
          <planeGeometry args={[w + 1.1, h + 1.3]} />
        </mesh>
        <mesh position={[mid, top - f / 2, z]} material={frame}>
          <boxGeometry args={[w, f, T + 0.04]} />
        </mesh>
        <mesh position={[mid, bottom + f / 2, z]} material={frame}>
          <boxGeometry args={[w, f, T + 0.04]} />
        </mesh>
        <mesh position={[from + f / 2, y, z]} material={frame}>
          <boxGeometry args={[f, h, T + 0.04]} />
        </mesh>
        <mesh position={[to - f / 2, y, z]} material={frame}>
          <boxGeometry args={[f, h, T + 0.04]} />
        </mesh>
        <mesh position={[mid, bottom + h * 0.68, z]} material={frame}>
          <boxGeometry args={[w, 0.03, 0.06]} />
        </mesh>
        <mesh position={[mid, bottom - 0.02, z + 0.08]} material={sill}>
          <boxGeometry args={[w + 0.16, 0.04, 0.16]} />
        </mesh>
      </group>
    );
  }

  // left wall of bump (x = room.minX)
  const x = room.minX + T / 2;
  return (
    <group>
      <mesh position={[x - 0.01, y, mid]} rotation={[0, Math.PI / 2, 0]} material={glass} renderOrder={2}>
        <planeGeometry args={[w, h]} />
      </mesh>
      <mesh position={[x - 0.45, y - 0.25, mid]} rotation={[0, Math.PI / 2, 0]} material={sky}>
        <planeGeometry args={[w + 1.1, h + 1.3]} />
      </mesh>
      <mesh position={[x, top - f / 2, mid]} material={frame}>
        <boxGeometry args={[T + 0.04, f, w]} />
      </mesh>
      <mesh position={[x, bottom + f / 2, mid]} material={frame}>
        <boxGeometry args={[T + 0.04, f, w]} />
      </mesh>
      <mesh position={[x, y, from + f / 2]} material={frame}>
        <boxGeometry args={[T + 0.04, h, f]} />
      </mesh>
      <mesh position={[x, y, to - f / 2]} material={frame}>
        <boxGeometry args={[T + 0.04, h, f]} />
      </mesh>
      <mesh position={[x + 0.08, bottom - 0.02, mid]} material={sill}>
        <boxGeometry args={[0.16, 0.04, w + 0.16]} />
      </mesh>
    </group>
  );
}

function RecFurnishings() {
  const p = COS_REC_ROOM.props;
  const walnut = useMat(PALETTE.walnut, { roughness: 0.55 });
  const oak = useMat(PALETTE.oakLight, { roughness: 0.5 });
  const wood = useMat(PALETTE.oak, { roughness: 0.6 });
  const felt = useMat(PALETTE.sageDark, { roughness: 0.85 });
  const snack = useMat(PALETTE.terracotta, { roughness: 0.55 });
  const arcadeBody = useMat(PALETTE.charcoal, { roughness: 0.45 });
  const screen = useMat('#7fb8ff', { roughness: 0.35, emissive: '#3a6ea5', emissiveIntensity: 0.5 });
  const fabric = useMat(PALETTE.teal, { roughness: 0.8 });
  const cream = useMat(PALETTE.cream, { roughness: 0.7 });
  const foliage = useMat(PALETTE.foliage[2]!, { roughness: 0.9 });
  const pot = useMat(PALETTE.clay, { roughness: 0.7 });
  const metal = useMat(PALETTE.metal, { roughness: 0.35, metalness: 0.55 });
  const shade = useMat(PALETTE.cream, { roughness: 0.6, emissive: '#ffe8b8', emissiveIntensity: 0.25 });
  const rug = useMat('#c4b59a', { roughness: 0.95 });
  const charcoal = useMat(PALETTE.charcoal);
  const canRed = useMat('#f87171', { roughness: 0.4 });
  const mustard = useMat(PALETTE.mustard);
  const graphiteSoft = useMat(PALETTE.graphiteSoft);
  const brandLed = useMat(BRAND, { emissive: BRAND, emissiveIntensity: 0.4 });

  return (
    <group name="rec-furnishings">
      <mesh position={[p.rug.x, 0.015, p.rug.z]} rotation={[-Math.PI / 2, 0, 0.08]} material={rug} receiveShadow>
        <planeGeometry args={[p.rug.w, p.rug.d]} />
      </mesh>

      {/* Workbench */}
      <mesh position={[p.workbench.x, p.workbench.h / 2, p.workbench.z]} material={walnut} castShadow receiveShadow>
        <boxGeometry args={[p.workbench.w, p.workbench.h, p.workbench.d]} />
      </mesh>
      <mesh position={[p.workbench.x, p.workbench.h + 0.03, p.workbench.z]} material={oak} castShadow>
        <boxGeometry args={[p.workbench.w + 0.08, 0.05, p.workbench.d + 0.06]} />
      </mesh>
      <mesh position={[p.workbench.x - 0.4, p.workbench.h + 0.12, p.workbench.z]} material={metal} castShadow>
        <boxGeometry args={[0.35, 0.1, 0.22]} />
      </mesh>
      <mesh position={[p.workbench.x + 0.35, p.workbench.h + 0.08, p.workbench.z]} material={cream} castShadow>
        <cylinderGeometry args={[0.05, 0.05, 0.1, 12]} />
      </mesh>

      {/* Game table */}
      <mesh position={[p.gameTable.x, p.gameTable.h / 2, p.gameTable.z]} material={wood} castShadow>
        <boxGeometry args={[p.gameTable.w, p.gameTable.h, p.gameTable.d]} />
      </mesh>
      <mesh position={[p.gameTable.x, p.gameTable.h + 0.02, p.gameTable.z]} material={felt}>
        <boxGeometry args={[p.gameTable.w * 0.9, 0.035, p.gameTable.d * 0.9]} />
      </mesh>
      <mesh position={[p.gameTable.x - 0.18, p.gameTable.h + 0.06, p.gameTable.z + 0.12]} material={cream}>
        <cylinderGeometry args={[0.045, 0.045, 0.03, 12]} />
      </mesh>
      <mesh position={[p.gameTable.x + 0.14, p.gameTable.h + 0.06, p.gameTable.z - 0.1]} material={charcoal}>
        <cylinderGeometry args={[0.045, 0.045, 0.03, 12]} />
      </mesh>

      {/* Snack bar */}
      <mesh position={[p.snackBar.x, p.snackBar.h / 2, p.snackBar.z]} material={snack} castShadow>
        <boxGeometry args={[p.snackBar.w, p.snackBar.h, p.snackBar.d]} />
      </mesh>
      <mesh position={[p.snackBar.x, p.snackBar.h + 0.03, p.snackBar.z]} material={oak}>
        <boxGeometry args={[p.snackBar.w + 0.06, 0.05, p.snackBar.d + 0.04]} />
      </mesh>
      <mesh position={[p.snackBar.x - 0.3, p.snackBar.h + 0.14, p.snackBar.z]} material={canRed}>
        <cylinderGeometry args={[0.07, 0.07, 0.24, 12]} />
      </mesh>
      <mesh position={[p.snackBar.x + 0.25, p.snackBar.h + 0.1, p.snackBar.z]} material={mustard}>
        <boxGeometry args={[0.28, 0.12, 0.18]} />
      </mesh>

      {/* Arcade */}
      <mesh position={[p.arcade.x, p.arcade.h / 2, p.arcade.z]} material={arcadeBody} castShadow>
        <boxGeometry args={[p.arcade.w, p.arcade.h, p.arcade.d]} />
      </mesh>
      <mesh position={[p.arcade.x, 1.2, p.arcade.z + p.arcade.d * 0.28]} material={screen}>
        <boxGeometry args={[p.arcade.w * 0.72, 0.48, 0.04]} />
      </mesh>
      <mesh position={[p.arcade.x, 0.78, p.arcade.z + p.arcade.d * 0.22]} material={graphiteSoft}>
        <boxGeometry args={[p.arcade.w * 0.55, 0.1, 0.22]} />
      </mesh>
      <mesh position={[p.arcade.x, p.arcade.h - 0.08, p.arcade.z]} material={brandLed}>
        <boxGeometry args={[p.arcade.w * 0.5, 0.03, 0.03]} />
      </mesh>

      {/* Sofa */}
      <mesh position={[p.sofa.x, 0.28, p.sofa.z]} material={fabric} castShadow>
        <boxGeometry args={[p.sofa.w, 0.32, p.sofa.d]} />
      </mesh>
      <mesh position={[p.sofa.x, 0.55, p.sofa.z - p.sofa.d * 0.28]} material={fabric} castShadow>
        <boxGeometry args={[p.sofa.w, 0.45, 0.18]} />
      </mesh>

      {/* Plant */}
      <mesh position={[p.plant.x, 0.18, p.plant.z]} material={pot}>
        <cylinderGeometry args={[0.14, 0.12, 0.36, 12]} />
      </mesh>
      <mesh position={[p.plant.x, 0.55, p.plant.z]} material={foliage}>
        <icosahedronGeometry args={[0.28, 0]} />
      </mesh>

      {/* Floor lamp */}
      <mesh position={[p.floorLamp.x, 0.7, p.floorLamp.z]} material={metal}>
        <cylinderGeometry args={[0.025, 0.025, 1.4, 8]} />
      </mesh>
      <mesh position={[p.floorLamp.x, 1.45, p.floorLamp.z]} material={shade}>
        <cylinderGeometry args={[0.18, 0.22, 0.28, 16]} />
      </mesh>
    </group>
  );
}

/** @deprecated Prefer CosRecRoom */
export function CosCloset() {
  return <CosRecRoom />;
}

export function CosRecRoom() {
  const phase = useOfficeStore((s) => s.cosStandby?.phase ?? 'steady');
  const activeId = useOfficeStore((s) => s.cosStandby?.activeId ?? 'pool-cos');
  const teleportById = useOfficeStore((s) => s.cosStandby?.teleportT ?? {});

  const door = COS_REC_ROOM.door;
  const room = COS_REC_ROOM.room;
  const cx = (room.minX + room.maxX) / 2;
  const cz = (room.minZ + room.maxZ) / 2;
  const rw = room.maxX - room.minX;
  const rd = room.maxZ - room.minZ;
  const H = WALL.height;
  const T = WALL.thickness;
  const doorOpen = phase === 'promoting' || phase === 'recovering' || phase === 'active_standby';
  const animations = useOfficeStore((s) => s.settings.animations);
  const doorPivot = useRef<THREE.Group>(null);
  const doorYaw = useRef(-0.1);

  useFrame((_, dt) => {
    if (!doorPivot.current) return;
    const target = doorOpen ? -1.2 : -0.1;
    if (!animations) doorYaw.current = target;
    else {
      doorYaw.current += (target - doorYaw.current) * (1 - Math.exp(-dt * 5));
      if (Math.abs(doorYaw.current - target) < 0.002) doorYaw.current = target;
    }
    doorPivot.current.rotation.y = doorYaw.current;
  });

  const wallMat = useMat(PALETTE.wall, { roughness: 0.88 });
  const wallSage = useMat(PALETTE.wallSage, { roughness: 0.86 });
  const floorMat = useMat(PALETTE.floorWood, { roughness: 0.72 });
  const trim = useMat(PALETTE.walnut, { roughness: 0.55 });
  const doorLeaf = useMat(PALETTE.walnutDark, { roughness: 0.6 });
  const graphite = useMat(PALETTE.graphite, { roughness: 0.5 });
  const sill = useMat(PALETTE.oak, { roughness: 0.55 });
  const glow = useMat(BRAND, { roughness: 0.4, emissive: BRAND, emissiveIntensity: 0.55 });
  const ceiling = useMat(PALETTE.cream, { roughness: 0.85 });
  const slabMat = useMat('#2b2723', { roughness: 0.95 });
  const lampGlow = useMat('#fff7e6', { emissive: '#ffe8b8', emissiveIntensity: 0.45, roughness: 0.4 });
  const knob = useMat('#d4af37', { metalness: 0.65, roughness: 0.3 });

  const windowMats = useMemo(() => {
    const sky = new THREE.MeshBasicMaterial({ map: skyTexture(), toneMapped: false });
    sky.color.setScalar(1.2);
    const glass = new THREE.MeshStandardMaterial({
      color: '#d4ecf7',
      transparent: true,
      opacity: 0.16,
      roughness: 0.05,
      metalness: 0.1,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    return { sky, glass };
  }, []);
  useEffect(
    () => () => {
      windowMats.sky.dispose();
      windowMats.glass.dispose();
    },
    [windowMats],
  );

  return (
    <group name="cos-rec-room">
      {/* Floating slab under the bump */}
      <mesh position={[cx, -0.25, cz]} material={slabMat} receiveShadow>
        <boxGeometry args={[rw + 0.35, 0.5, rd + 0.35]} />
      </mesh>

      {/* Floor */}
      <mesh position={[cx, -0.01, cz]} receiveShadow material={floorMat}>
        <boxGeometry args={[rw, 0.05, rd]} />
      </mesh>

      {/* Walls with window cutouts (same approach as main buildRoom wallPieces) */}
      {wallSegments(room.minX, room.maxX, COS_REC_ROOM.windows.filter((w) => w.wall === 'rear'), H).map((seg, i) => (
        <mesh
          key={`rear-${i}`}
          position={[(seg.u0 + seg.u1) / 2, (seg.y0 + seg.y1) / 2, room.minZ + T / 2]}
          material={wallMat}
          castShadow
          receiveShadow
        >
          <boxGeometry args={[seg.u1 - seg.u0, seg.y1 - seg.y0, T]} />
        </mesh>
      ))}
      {wallSegments(room.minZ, room.maxZ, COS_REC_ROOM.windows.filter((w) => w.wall === 'left'), H).map((seg, i) => (
        <mesh
          key={`left-${i}`}
          position={[room.minX + T / 2, (seg.y0 + seg.y1) / 2, (seg.u0 + seg.u1) / 2]}
          material={wallSage}
          castShadow
          receiveShadow
        >
          <boxGeometry args={[T, seg.y1 - seg.y0, seg.u1 - seg.u0]} />
        </mesh>
      ))}
      {/* Right wall (solid) */}
      <mesh position={[room.maxX - T / 2, H / 2, cz]} material={wallSage} castShadow receiveShadow>
        <boxGeometry args={[T, H, rd]} />
      </mesh>
      {/* Open to the sky — no ceiling so standbys stay visible from the main floor */}
      {/* Soft overhead glow bars (not a solid lid) */}
      <mesh position={[cx - 1.2, H - 0.08, cz]} material={lampGlow}>
        <boxGeometry args={[1.6, 0.04, 0.28]} />
      </mesh>
      <mesh position={[cx + 1.4, H - 0.08, cz]} material={lampGlow}>
        <boxGeometry args={[1.6, 0.04, 0.28]} />
      </mesh>
      <mesh position={[cx, H - 0.1, room.minZ + 0.08]} material={glow}>
        <boxGeometry args={[rw * 0.55, 0.025, 0.02]} />
      </mesh>

      {/* Baseboards */}
      <mesh position={[cx, 0.045, room.minZ + 0.04]} material={graphite}>
        <boxGeometry args={[rw, 0.09, 0.025]} />
      </mesh>
      <mesh position={[room.minX + 0.04, 0.045, cz]} material={graphite}>
        <boxGeometry args={[0.025, 0.09, rd]} />
      </mesh>
      <mesh position={[room.maxX - 0.04, 0.045, cz]} material={graphite}>
        <boxGeometry args={[0.025, 0.09, rd]} />
      </mesh>

      {/* Rec-room windows */}
      {COS_REC_ROOM.windows.map((w, i) => (
        <RecWindow
          key={i}
          wall={w.wall}
          from={w.from}
          to={w.to}
          bottom={w.bottom}
          top={w.top}
          glass={windowMats.glass}
          sky={windowMats.sky}
          frame={graphite}
          sill={sill}
        />
      ))}

      {/* Door casing (office side of shared wall) */}
      <mesh position={[door.x - door.width / 2 - 0.05, door.height / 2, door.z + 0.04]} material={trim} castShadow>
        <boxGeometry args={[0.08, door.height + 0.12, 0.08]} />
      </mesh>
      <mesh position={[door.x + door.width / 2 + 0.05, door.height / 2, door.z + 0.04]} material={trim} castShadow>
        <boxGeometry args={[0.08, door.height + 0.12, 0.08]} />
      </mesh>
      <mesh position={[door.x, door.height + 0.06, door.z + 0.04]} material={trim}>
        <boxGeometry args={[door.width + 0.22, 0.1, 0.08]} />
      </mesh>
      <group ref={doorPivot} position={[door.x + door.width / 2 - 0.05, 0, door.z + 0.06]} rotation={[0, -0.1, 0]}>
        <mesh position={[-door.width * 0.46, door.height / 2, 0]} material={doorLeaf} castShadow>
          <boxGeometry args={[door.width * 0.92, door.height * 0.96, 0.05]} />
        </mesh>
        <mesh position={[-0.14, door.height * 0.48, 0.035]} material={knob}>
          <sphereGeometry args={[0.035, 10, 10]} />
        </mesh>
      </group>
      <Text position={[door.x, door.height + 0.32, door.z + 0.09]} fontSize={0.13} color={PALETTE.sageDark} anchorX="center" anchorY="middle">
        CoS REC
      </Text>

      <RecFurnishings />

      {COS_REC_ROOM.standbys.map((s) => {
        const isActive = activeId === s.id;
        const t = teleportById[s.id] ?? (isActive ? 1 : 0);
        return <StandbyFigure key={s.id} spot={s} active={isActive} teleportT={t} />;
      })}
    </group>
  );
}
