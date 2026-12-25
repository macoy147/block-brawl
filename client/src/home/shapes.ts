import type { PieceType } from "@block-brawl/shared";

export const PIECE_TYPES: readonly PieceType[] = ["I", "O", "T", "S", "Z", "J", "L"] as const;

export const PIECE_CELLS: Record<PieceType, ReadonlyArray<readonly [number, number]>> = {
  I: [
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 0],
  ],
  O: [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ],
  T: [
    [1, 0],
    [0, 1],
    [1, 1],
    [2, 1],
  ],
  S: [
    [1, 0],
    [2, 0],
    [0, 1],
    [1, 1],
  ],
  Z: [
    [0, 0],
    [1, 0],
    [1, 1],
    [2, 1],
  ],
  J: [
    [0, 0],
    [0, 1],
    [1, 1],
    [2, 1],
  ],
  L: [
    [2, 0],
    [0, 1],
    [1, 1],
    [2, 1],
  ],
};

export const PIECE_BOUNDS: Record<PieceType, { w: number; h: number }> = {
  I: { w: 4, h: 1 },
  O: { w: 2, h: 2 },
  T: { w: 3, h: 2 },
  S: { w: 3, h: 2 },
  Z: { w: 3, h: 2 },
  J: { w: 3, h: 2 },
  L: { w: 3, h: 2 },
};

const rgbaCache = new Map<string, string>();

export function hexToRgba(hex: string, alpha: number): string {
  const clamped = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  const aKey = clamped.toFixed(2);
  const key = `${hex}|${aKey}`;
  const cached = rgbaCache.get(key);
  if (cached) return cached;
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const num = parseInt(clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  const out = `rgba(${r},${g},${b},${aKey})`;
  if (rgbaCache.size < 512) {
    rgbaCache.set(key, out);
  }
  return out;
}

export function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
