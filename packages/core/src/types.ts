/**
 * Shared domain types for the N-Tetris deterministic engine.
 * This package is platform agnostic: it must run identically in the browser
 * (client prediction / solo practice) and in Node (authoritative server).
 */

export type PieceType = 'I' | 'J' | 'L' | 'O' | 'S' | 'T' | 'Z';

export type ItemCode = '+' | 'C' | 'B' | 'R' | 'G' | 'Q' | 'S' | 'X';

export type Rotation = 0 | 1 | 2 | 3;

export type GameMode = 'item' | 'normal';

/** A single occupied cell. `c` is a tetromino letter or 'G' for garbage. */
export interface CellData {
  readonly c: PieceType | 'G';
  readonly item: ItemCode | null;
}

export type Cell = CellData | null;

export type Board = Cell[][];

export interface ActivePiece {
  type: PieceType;
  rot: Rotation;
  x: number;
  y: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Board geometry: 10 wide, 20 visible rows plus 2 hidden buffer rows on top. */
export const COLS = 10;
export const HIDDEN_ROWS = 2;
export const VISIBLE_ROWS = 20;
export const ROWS = VISIBLE_ROWS + HIDDEN_ROWS;

export const MAX_ITEMS = 8;
export const LOCK_DELAY_MS = 500;
export const MAX_LOCK_RESETS = 15;

/** Default input tuning, shared by the client and the AI harness. */
export interface InputSettings {
  /** Delayed auto shift, ms. */
  das: number;
  /** Auto repeat rate, ms (0 = instant). */
  arr: number;
  /** Soft drop speed in cells per second. */
  softDrop: number;
}

export const DEFAULT_INPUT: InputSettings = { das: 140, arr: 30, softDrop: 20 };

/** Events emitted by the engine, drained by the caller every tick. */
export type EngineEvent =
  | { type: 'spawn'; piece: PieceType }
  | { type: 'move' }
  | { type: 'rotate'; kick: number }
  | { type: 'lock'; piece: PieceType }
  | {
      type: 'clear';
      lines: number;
      label: string;
      points: number;
      /** Consecutive-tetris bonus included in `points` (0 otherwise). */
      bonus: number;
      /** Consecutive 4-line clears including this one (0 when not a tetris). */
      streak: number;
      attack: number;
      combo: number;
    }
  | { type: 'garbage'; lines: number }
  | { type: 'itemGain'; code: ItemCode }
  | { type: 'levelUp'; level: number }
  | { type: 'attack'; amount: number }
  | { type: 'gameOver' };

/** Wire friendly snapshot: compact board rows plus sparse item markers. */
export interface EngineSnapshot {
  tick: number;
  /** ROWS strings of COLS chars: '.', 'I', 'J', ... 'G' */
  board: string[];
  /** Sparse item markers: [row * COLS + col, code] */
  boardItems: Array<[number, ItemCode]>;
  active: ActivePiece | null;
  ghost: number;
  queue: PieceType[];
  score: number;
  lines: number;
  level: number;
  combo: number;
  /** Highest combo reached this match (consecutive line-clearing locks). */
  maxCombo: number;
  /** Consecutive 4-line clears (연속 테트리스). */
  tetrisStreak: number;
  pending: number;
  slots: ItemCode[];
  alive: boolean;
}
