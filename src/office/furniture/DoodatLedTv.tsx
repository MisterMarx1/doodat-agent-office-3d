/**
 * Animated digital LED TV on the chalkboard wall — shows live https://doodat.ai
 * via an Html iframe overlay (doodat mode). Prefer-existing-oss: plain iframe, no capture SDK.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import { PLACES } from '../layout.ts';

const SITE = 'https://doodat.ai';

export function DoodatLedTv() {
  const lg = PLACES.logo;
  const frameRef = useRef<THREE.Mesh>(null);
  const pulse = useMemo(() => ({ t: 0, lastWrite: -1 }), []);

  useFrame((_, dt) => {
    pulse.t += dt;
    // Throttle emissive writes (~20Hz) — visual pulse unchanged, less GPU uniform traffic.
    if (pulse.t - pulse.lastWrite < 0.05) return;
    pulse.lastWrite = pulse.t;
    if (frameRef.current) {
      const m = frameRef.current.material as THREE.MeshStandardMaterial;
      m.emissiveIntensity = 0.35 + Math.sin(pulse.t * 3.2) * 0.12;
    }
  });

  const w = lg.w;
  const h = lg.w * (392 / 1280);

  return (
    <group name="doodat-led-tv" position={[lg.x, lg.y, -9 + 0.06]}>
      {/* LED bezel */}
      <mesh ref={frameRef} position={[0, 0, -0.02]}>
        <planeGeometry args={[w + 0.12, h + 0.12]} />
        <meshStandardMaterial color="#0a0f0a" emissive="#77dd77" emissiveIntensity={0.4} roughness={0.4} metalness={0.6} />
      </mesh>
      {/* Screen glass */}
      <mesh position={[0, 0, -0.01]}>
        <planeGeometry args={[w, h]} />
        <meshBasicMaterial color="#020403" />
      </mesh>
      <Html
        transform
        occlude={false}
        // Skip per-frame raycast occlusion (drei Html tax); billboard still tracks the wall plane.
        distanceFactor={1.15}
        position={[0, 0, 0.01]}
        style={{
          width: `${Math.round(w * 220)}px`,
          height: `${Math.round(h * 220)}px`,
          borderRadius: '6px',
          overflow: 'hidden',
          boxShadow: '0 0 18px rgba(119,221,119,0.35)',
          border: '2px solid rgba(119,221,119,0.55)',
          background: '#020403',
          willChange: 'transform',
          contain: 'strict',
        }}
      >
        <div
          style={{
            width: '100%',
            height: '100%',
            position: 'relative',
            background: 'linear-gradient(180deg,#031a08,#020403)',
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 4,
              left: 8,
              zIndex: 2,
              fontFamily: 'ui-monospace, monospace',
              fontSize: 10,
              color: '#77dd77',
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              opacity: 0.9,
            }}
          >
            LED · live · doodat.ai
          </div>
          <iframe
            title="doodat.ai live"
            src={SITE}
            style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
          {/* scanline overlay */}
          <div
            aria-hidden
            style={{
              pointerEvents: 'none',
              position: 'absolute',
              inset: 0,
              background:
                'repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(0,0,0,0.08) 3px)',
              mixBlendMode: 'multiply',
            }}
          />
        </div>
      </Html>
    </group>
  );
}
