/**
 * Deterministic lightweight FNV-1a 32-bit checksum for target reference curves.
 * Stored on saved sessions so My Sound can honestly detect if a rig's base target
 * was later replaced with a different DF/target file.
 * Pure TypeScript — zero DOM/Web Audio dependencies.
 */

import type { FRCurve, TargetKind } from '../types/index.ts';

function fnv1aUpdateString(hash: number, text: string): number {
  let h = hash;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h;
}

function fnv1aUpdateInt32(hash: number, value: number): number {
  let h = hash;
  h ^= value & 0xff;
  h = Math.imul(h, 0x01000193);
  h ^= (value >>> 8) & 0xff;
  h = Math.imul(h, 0x01000193);
  h ^= (value >>> 16) & 0xff;
  h = Math.imul(h, 0x01000193);
  h ^= (value >>> 24) & 0xff;
  h = Math.imul(h, 0x01000193);
  return h;
}

/**
 * Computes a deterministic 8-character hex FNV-1a checksum over `rigType`, `targetKind`,
 * and `curve.spl` values rounded to 3 decimal places.
 */
export function computeTargetChecksum(
  curve: Pick<FRCurve, 'rigType' | 'spl'>,
  targetKind: TargetKind = 'final_base_target',
): string {
  let hash = 0x811c9dc5;
  hash = fnv1aUpdateString(hash, curve.rigType ?? 'OTHER');
  hash = fnv1aUpdateString(hash, '|');
  hash = fnv1aUpdateString(hash, targetKind);
  hash = fnv1aUpdateString(hash, '|');
  hash = fnv1aUpdateInt32(hash, curve.spl.length);

  for (let i = 0; i < curve.spl.length; i++) {
    const raw = curve.spl[i] ?? 0;
    const scaled = Number.isFinite(raw) ? Math.round(raw * 1000) : 0;
    hash = fnv1aUpdateInt32(hash, scaled === 0 ? 0 : scaled);
  }

  return (hash >>> 0).toString(16).padStart(8, '0');
}
