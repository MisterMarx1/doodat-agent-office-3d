/**
 * Per-agent / overlay frame hooks — visibility gating + throttle helpers
 * (performance audit unpark: skip work for off-screen or far characters).
 */
import * as THREE from 'three';

const _frustum = new THREE.Frustum();
const _proj = new THREE.Matrix4();
const _v = new THREE.Vector3();

/**
 * Build (or refresh) a camera frustum once per frame.
 * Call from Characters / a shared tick; pass the result into per-agent checks.
 */
export function updateCameraFrustum(
  camera: THREE.Camera,
  target: THREE.Frustum = _frustum,
  scratch: THREE.Matrix4 = _proj,
): THREE.Frustum {
  scratch.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  target.setFromProjectionMatrix(scratch);
  return target;
}

/**
 * True when a world position is roughly in a prebuilt camera frustum.
 * Prefer this over `isInCameraView` inside per-agent useFrame loops.
 */
export function isInFrustum(
  frustum: THREE.Frustum,
  camera: THREE.Camera,
  x: number,
  y: number,
  z: number,
  margin = 1.5,
): boolean {
  _v.set(x, y, z);
  if (frustum.containsPoint(_v)) return true;
  const dist = camera.position.distanceTo(_v);
  return dist < 8 * margin;
}

/**
 * Convenience: rebuild frustum then test (tests / one-off callers).
 * Characters should use `updateCameraFrustum` once + `isInFrustum` per agent.
 */
export function isInCameraView(
  camera: THREE.Camera,
  x: number,
  y: number,
  z: number,
  margin = 1.5,
): boolean {
  return isInFrustum(updateCameraFrustum(camera), camera, x, y, z, margin);
}

/**
 * Stagger which agents get a full pose update this frame.
 * Returns true when `key` should run expensive animation this tick.
 */
export function shouldUpdateAgentFrame(key: string, frame: number, inView: boolean): boolean {
  if (!inView) {
    // Off-screen: update ~4Hz equivalent (every 15 frames) so they don't freeze forever.
    return frame % 15 === hashKey(key) % 15;
  }
  return true;
}

function hashKey(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Throttle a repeating action to at most `hz` times per second. */
export function createHzThrottle(hz: number): (nowSec: number) => boolean {
  const interval = 1 / Math.max(1, hz);
  let last = -Infinity;
  return (nowSec: number) => {
    if (nowSec - last < interval) return false;
    last = nowSec;
    return true;
  };
}
