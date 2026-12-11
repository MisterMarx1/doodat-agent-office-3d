/**
 * DODAT Fibonacci BrandMark helpers (HOME spiral).
 * Source: C:\coding\dodatdotai\frontend\src\app\chars\engine\geometry.ts
 */

export type FibVariantId = 'mark-spin' | 'mark-breathe' | 'mark-orbit' | 'mark-zoom';

export interface FibNode {
  x: number;
  y: number;
  r: number;
}

/** Exact HOME chain (lens + 4 tangent rings). */
export const DODAT_HOME: readonly FibNode[] = [
  { x: 110, y: 110, r: 100 },
  { x: 110, y: 73.6, r: 63.6 },
  { x: 137.28, y: 73.6, r: 36.32 },
  { x: 137.86, y: 90.19, r: 19.72 },
  { x: 126.57, y: 90.98, r: 8.4 },
] as const;

export const FIB_VARIANTS: readonly FibVariantId[] = [
  'mark-spin',
  'mark-breathe',
  'mark-orbit',
  'mark-zoom',
];

export function pickFibVariant(exclude?: FibVariantId, rng = Math.random): FibVariantId {
  const pool = exclude ? FIB_VARIANTS.filter((v) => v !== exclude) : [...FIB_VARIANTS];
  return pool[Math.floor(rng() * pool.length)] ?? 'mark-spin';
}
