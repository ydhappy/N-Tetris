import { SHAPES } from './pieces.js';
import type { Cell, CellData, ItemCode, PieceType, Rotation } from './types.js';
import { COLS, ROWS } from './types.js';
import type { Rng } from './rng.js';

export function createBoard(): Cell[][] {
  const board: Cell[][] = [];
  for (let y = 0; y < ROWS; y++) {
    const row: Cell[] = [];
    for (let x = 0; x < COLS; x++) row.push(null);
    board.push(row);
  }
  return board;
}

export function cloneBoard(board: Cell[][]): Cell[][] {
  return board.map((row) => row.slice());
}

export function emptyRow(): Cell[] {
  const row: Cell[] = [];
  for (let x = 0; x < COLS; x++) row.push(null);
  return row;
}

/** True when the piece would overlap a wall, the floor or a settled block. */
export function collides(
  board: Cell[][],
  type: PieceType,
  rot: Rotation,
  px: number,
  py: number
): boolean {
  for (const cell of SHAPES[type][rot]) {
    const x = px + cell.x;
    const y = py + cell.y;
    // The two buffer rows are the ceiling: a piece may never sit above them.
    // Treating y < 0 as blocked keeps kicks from parking cells outside the
    // board, where they would silently vanish when the piece locks.
    if (x < 0 || x >= COLS || y < 0 || y >= ROWS) return true;
    if (board[y][x]) return true;
  }
  return false;
}

export function pieceCells(type: PieceType, rot: Rotation, px: number, py: number) {
  return SHAPES[type][rot].map((c) => ({ x: px + c.x, y: py + c.y }));
}

/** Lowest y the piece can occupy from the given position (ghost / AI drop). */
export function dropY(
  board: Cell[][],
  type: PieceType,
  rot: Rotation,
  px: number,
  py: number
): number {
  let y = py;
  let guard = 0;
  while (!collides(board, type, rot, px, y + 1) && guard++ < ROWS + 4) y++;
  return y;
}

export interface ClearResult {
  cleared: number;
  itemCodes: ItemCode[];
  /** Rows that were removed, bottom-most first (for effects). */
  rows: number[];
}

/**
 * Removes full rows, pulls everything above down and collects the items that
 * were sitting inside the cleared rows.
 */
export function clearFullRows(board: Cell[][]): ClearResult {
  const rows: number[] = [];
  for (let y = 0; y < ROWS; y++) {
    const row = board[y];
    let full = true;
    for (let x = 0; x < COLS; x++) {
      if (!row[x]) {
        full = false;
        break;
      }
    }
    if (full) rows.push(y);
  }

  const itemCodes: ItemCode[] = [];
  if (rows.length === 0) return { cleared: 0, itemCodes, rows };

  for (const y of rows) {
    for (const cell of board[y]) {
      if (cell && cell.item) itemCodes.push(cell.item);
    }
  }

  const kept: Cell[][] = [];
  for (let y = 0; y < ROWS; y++) {
    if (!rows.includes(y)) kept.push(board[y]);
  }
  while (kept.length < ROWS) kept.unshift(emptyRow());
  board.length = 0;
  for (const row of kept) board.push(row);

  return { cleared: rows.length, itemCodes, rows: rows.reverse() };
}

export function countBlocks(board: Cell[][]): number {
  let n = 0;
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) if (board[y][x]) n++;
  }
  return n;
}

/** True when anything reached the hidden buffer rows (top out). */
export function isOverflowing(board: Cell[][]): boolean {
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < COLS; x++) if (board[y][x]) return true;
  }
  return false;
}

export interface GarbageResult {
  overflow: boolean;
  hole: number;
}

/**
 * Pushes `count` garbage rows in from the bottom. A single hole column keeps
 * the garbage diggable; a little randomness keeps it from being too tidy.
 */
export function insertGarbage(
  board: Cell[][],
  count: number,
  rng: Rng,
  holeColumn?: number
): GarbageResult {
  const overflow = isOverflowing(board);
  if (overflow) return { overflow: true, hole: -1 };

  // Pushing garbage lifts the stack by `count` rows. If anything already sits
  // in those rows it would be pushed out of the field: that is a top out, and
  // the board must be left untouched so no blocks disappear silently.
  for (let y = 0; y < Math.min(count, ROWS); y++) {
    for (let x = 0; x < COLS; x++) {
      if (board[y][x]) return { overflow: true, hole: -1 };
    }
  }

  const hole = holeColumn ?? rng.int(COLS);
  for (let i = 0; i < count; i++) {
    board.shift();
    const row: Cell[] = emptyRow();
    for (let x = 0; x < COLS; x++) {
      if (x !== hole) row[x] = { c: 'G', item: null };
    }
    board.push(row);
  }
  return { overflow: false, hole };
}

export function makeCell(c: PieceType | 'G', item: ItemCode | null = null): CellData {
  return { c, item };
}

export function columnHeights(board: Cell[][]): number[] {
  const heights: number[] = [];
  for (let x = 0; x < COLS; x++) {
    let h = 0;
    for (let y = 0; y < ROWS; y++) {
      if (board[y][x]) {
        h = ROWS - y;
        break;
      }
    }
    heights.push(h);
  }
  return heights;
}

export interface BoardMetrics {
  aggregateHeight: number;
  holes: number;
  bumpiness: number;
  maxHeight: number;
  heights: number[];
}

export function boardMetrics(board: Cell[][]): BoardMetrics {
  const heights: number[] = [];
  let aggregateHeight = 0;
  let holes = 0;
  let maxHeight = 0;

  for (let x = 0; x < COLS; x++) {
    let h = 0;
    let seen = false;
    for (let y = 0; y < ROWS; y++) {
      if (board[y][x]) {
        if (!seen) {
          seen = true;
          h = ROWS - y;
        }
      } else if (seen) {
        holes++;
      }
    }
    heights.push(h);
    aggregateHeight += h;
    if (h > maxHeight) maxHeight = h;
  }

  let bumpiness = 0;
  for (let i = 0; i < COLS - 1; i++) bumpiness += Math.abs(heights[i] - heights[i + 1]);

  return { aggregateHeight, holes, bumpiness, maxHeight, heights };
}

/** Serialises a board to the compact wire format used by snapshots. */
export function encodeBoard(board: Cell[][]): { rows: string[]; items: Array<[number, ItemCode]> } {
  const rows: string[] = [];
  const items: Array<[number, ItemCode]> = [];
  for (let y = 0; y < ROWS; y++) {
    let s = '';
    for (let x = 0; x < COLS; x++) {
      const cell = board[y][x];
      s += cell ? cell.c : '.';
      if (cell && cell.item) items.push([y * COLS + x, cell.item]);
    }
    rows.push(s);
  }
  return { rows, items };
}

export function decodeBoard(rows: string[], items: Array<[number, ItemCode]>): Cell[][] {
  const board = createBoard();
  for (let y = 0; y < ROWS; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < COLS; x++) {
      const ch = row[x] ?? '.';
      if (ch !== '.') board[y][x] = { c: ch as PieceType | 'G', item: null };
    }
  }
  for (const [idx, code] of items) {
    const y = Math.floor(idx / COLS);
    const x = idx % COLS;
    const cell = board[y]?.[x];
    if (cell) board[y][x] = { c: cell.c, item: code };
  }
  return board;
}
