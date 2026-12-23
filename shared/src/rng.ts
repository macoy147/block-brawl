import { PIECE_TYPES } from "./constants.js";
import type { PieceType } from "./types.js";

/**
 * Deterministic 32-bit PRNG (Mulberry32).
 * Shared by both server and clients so the 7-bag sequence matches identically.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SevenBagSequence {
  private readonly rng: () => number;
  private readonly sequence: PieceType[] = [];

  constructor(seed: number) {
    this.rng = mulberry32(seed);
  }

  private ensureLength(needed: number): void {
    while (this.sequence.length < needed) {
      const bag = [...PIECE_TYPES];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        const tmp = bag[i];
        bag[i] = bag[j];
        bag[j] = tmp;
      }
      this.sequence.push(...bag);
    }
  }

  pieceAt(index: number): PieceType {
    if (index < 0) {
      throw new RangeError(`Piece index must be non-negative, got ${index}`);
    }
    this.ensureLength(index + 1);
    return this.sequence[index];
  }

  peek(startIndex: number, count: number): PieceType[] {
    if (count <= 0) return [];
    this.ensureLength(startIndex + count);
    return this.sequence.slice(startIndex, startIndex + count);
  }
}
