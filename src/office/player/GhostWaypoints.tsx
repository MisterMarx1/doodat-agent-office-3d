/**
 * RuneScape-style click spark + dashed yellow path along the ghost's walk route.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useOfficeStore } from '../../state/store.ts';
import { animationsOn, animSpeed } from '../runtime.ts';

const SPARK_MS = 900;
const PATH_Y = 0.04;

export function GhostWaypoints() {
  const path = useOfficeStore((s) => s.ghostPath);
  const spark = useOfficeStore((s) => s.ghostClickSpark);
  const sparkGroup = useRef<THREE.Group>(null);

  const lineMat = useMemo(
    () =>
      new THREE.LineDashedMaterial({
        color: '#e8c547',
        dashSize: 0.22,
        gapSize: 0.14,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    [],
  );
  const lineObj = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    const line = new THREE.Line(geo, lineMat);
    line.frustumCulled = false;
    line.visible = false;
    return line;
  }, [lineMat]);

  useEffect(
    () => () => {
      lineObj.geometry.dispose();
      lineMat.dispose();
    },
    [lineObj, lineMat],
  );

  const sparkRingMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#f5e6a3',
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    [],
  );
  const sparkCoreMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#fff8d0',
        transparent: true,
        opacity: 1,
        depthWrite: false,
        toneMapped: false,
      }),
    [],
  );

  useFrame((_, delta) => {
    const speed = animationsOn() ? animSpeed() : 1;
    if (path.length >= 2) {
      const positions = new Float32Array(path.length * 3);
      for (let i = 0; i < path.length; i++) {
        positions[i * 3] = path[i]!.x;
        positions[i * 3 + 1] = PATH_Y;
        positions[i * 3 + 2] = path[i]!.z;
      }
      lineObj.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      lineObj.geometry.computeBoundingSphere();
      lineObj.computeLineDistances();
      lineObj.visible = true;
      lineMat.dashOffset -= delta * 1.6 * speed;
    } else {
      lineObj.visible = false;
    }

    const g = sparkGroup.current;
    if (!g || !spark) {
      if (g) g.visible = false;
      return;
    }
    const age = Date.now() - spark.at;
    if (age > SPARK_MS) {
      g.visible = false;
      return;
    }
    g.visible = true;
    g.position.set(spark.x, 0.05, spark.z);
    const t = age / SPARK_MS;
    g.scale.setScalar(0.25 + t * 1.4);
    sparkRingMat.opacity = (1 - t) * 0.75;
    sparkCoreMat.opacity = (1 - t) * (1 - t);
  });

  return (
    <group name="ghost-waypoints">
      <primitive object={lineObj} />
      <group ref={sparkGroup} visible={false}>
        <mesh material={sparkCoreMat} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.08, 16]} />
        </mesh>
        <mesh material={sparkRingMat} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.12, 0.18, 24]} />
        </mesh>
        <mesh material={sparkRingMat} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]}>
          <ringGeometry args={[0.22, 0.28, 24]} />
        </mesh>
      </group>
    </group>
  );
}
