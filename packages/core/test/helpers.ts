import type { GameEngine } from '../src/index.js';
import { COLS, HIDDEN_ROWS, ROWS, createBoard } from '../src/index.js';
import type { PieceType, Rotation } from '../src/index.js';

export const BOTTOM = ROWS - 1;

/** Replaces the engine's board with an empty one. */
export function clearBoard(engine: GameEngine): void {
  engine.board = createBoard();
}

/** Fills whole rows except one column (used to set up line clears). */
export function fillRows(engine: GameEngine, rows: number[], exceptCol = -1): void {
  const board = createBoard();
  for (const y of rows) {
    for (let x = 0; x < COLS; x++) {
      if (x !== exceptCol) board[y][x] = { c: 'J', item: null };
    }
  }
  engine.board = board;
}

/** Places a piece on specific coordinates without touching the queue. */
export function place(engine: GameEngine, type: PieceType, rot: Rotation, x: number, y: number): void {
  engine.active = { type, rot, x, y };
}

/** Drains events and returns them. */
export function events(engine: GameEngine) {
  return engine.drain();
}

export function boardCells(engine: GameEngine): number {
  let n = 0;
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) if (engine.board[y][x]) n++;
  }
  return n;
}

export function fullRows(engine: GameEngine): number {
  let n = 0;
  for (let y = 0; y < ROWS; y++) {
    let full = true;
    for (let x = 0; x < COLS; x++) if (!engine.board[y][x]) { full = false; break; }
    if (full) n++;
  }
  return n;
}

export function maxHeight(engine: GameEngine): number {
  let max = 0;
  for (let x = 0; x < COLS; x++) {
    for (let y = 0; y < ROWS; y++) {
      if (engine.board[y][x]) {
        max = Math.max(max, ROWS - y);
        break;
      }
    }
  }
  return max;
}

export { HIDDEN_ROWS, ROWS, COLS };
