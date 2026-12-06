import { PIECE_TYPES } from './pieces.js';
import type { PieceType } from './types.js';

/**
 * Deterministic RNG (mulberry32). The engine never touches Math.random so a
 * given seed always reproduces the same piece sequence on client and server.
 */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Uniform float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform integer in [0, n). */
  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  pick<T>(arr: readonly T[]): T {
    return arr[this.int(arr.length)];
  }
}

/**
 * 7-bag randomizer: every bag contains each tetromino exactly once, shuffled.
 * This is what modern Tetris (and Netmarble) use to avoid long droughts.
 */
export class BagRandomizer {
  private bag: PieceType[] = [];

  constructor(private readonly rng: Rng) {}

  next(): PieceType {
    if (this.bag.length === 0) {
      this.bag = PIECE_TYPES.slice();
      for (let i = this.bag.length - 1; i > 0; i--) {
        const j = this.rng.int(i + 1);
        const tmp = this.bag[i];
        this.bag[i] = this.bag[j];
        this.bag[j] = tmp;
      }
    }
    return this.bag.pop() as PieceType;
  }

  /** Peek the remaining pieces of the current bag (debug / tests). */
  remaining(): readonly PieceType[] {
    return this.bag.slice();
  }
}
