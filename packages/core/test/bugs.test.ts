import { describe, expect, it } from 'vitest';
import {
  COLS,
  GameEngine,
  HIDDEN_ROWS,
  MAX_ITEMS,
  MAX_LOCK_RESETS,
  ROWS,
  createBoard,
  insertGarbage,
  pieceCells
} from '../src/index.js';
import { Rng } from '../src/index.js';
import { BOTTOM, clearBoard, fillRows, place } from './helpers.js';

/** True when every cell of the active piece is inside the board and free. */
function activeIsClean(engine: GameEngine): boolean {
  if (!engine.active) return true;
  const p = engine.active;
  for (const cell of pieceCells(p.type, p.rot, p.x, p.y)) {
    if (cell.x < 0 || cell.x >= COLS) return false;
    if (cell.y < 0 || cell.y >= ROWS) return false;
    if (engine.board[cell.y][cell.x]) return false;
  }
  return true;
}

describe('lock delay reset cap', () => {
  it('spends at most 15 resets and then locks the piece', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 4 });
    clearBoard(engine);
    place(engine, 'O', 0, 3, ROWS - 2);

    let resets = 0;
    let locked = false;
    for (let i = 0; i < 40; i++) {
      const before = engine.active;
      engine.move(i % 2 === 0 ? 1 : -1);
      resets = engine.lockResetCount;
      engine.tick(40);
      if (engine.active !== before) {
        locked = true;
        break;
      }
    }

    expect(resets).toBe(MAX_LOCK_RESETS);
    expect(locked).toBe(true);
  });

  it('never exceeds the cap even with constant movement', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 4 });
    clearBoard(engine);
    place(engine, 'O', 0, 3, ROWS - 2);
    for (let i = 0; i < 200; i++) {
      engine.move(i % 2 === 0 ? 1 : -1);
      engine.tick(1);
      expect(engine.lockResetCount).toBeLessThanOrEqual(MAX_LOCK_RESETS);
    }
  });

  it('refreshes the reset budget when the piece reaches a new lowest row', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 4 });
    clearBoard(engine);
    place(engine, 'O', 0, 3, ROWS - 6);
    expect(engine.softDrop()).toBe(true);
    expect(engine.lockResetCount).toBe(0);
  });
});

describe('hidden buffer / spawn', () => {
  it('treats the area above the buffer as solid so pieces never vanish', () => {
    const board = createBoard();
    // Guard: the lowest row of the I piece at y = -1 would sit on row 0 and
    // must count as a collision instead of being silently dropped on lock.
    const engine = new GameEngine({ mode: 'normal', seed: 2 });
    engine.board = board;
    engine.active = { type: 'I', rot: 0, x: 3, y: -3 };
    expect(engine.hasValidActivePiece()).toBe(false);
    expect(engine.rotate(1)).toBe(false);
    expect(engine.active!.y).toBe(-3);
  });

  it('does not top out when a rotation near the ceiling is rejected', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 2 });
    clearBoard(engine);
    place(engine, 'T', 0, 3, 0);
    const y = engine.active!.y;
    engine.rotate(1);
    expect(engine.alive).toBe(true);
    expect(engine.active!.y).toBeGreaterThanOrEqual(y - 2);
    for (const cell of pieceCells(engine.active!.type, engine.active!.rot, engine.active!.x, engine.active!.y)) {
      expect(cell.y).toBeGreaterThanOrEqual(0);
    }
  });

  it('tops out when garbage would push blocks out of the field', () => {
    const board = createBoard();
    board[0][0] = { c: 'J', item: null };
    const before = board.map((row) => row.map((cell) => (cell ? cell.c : '.'))).join('|');
    const result = insertGarbage(board, 2, new Rng(1));
    expect(result.overflow).toBe(true);
    const after = board.map((row) => row.map((cell) => (cell ? cell.c : '.'))).join('|');
    expect(after).toBe(before);
  });
});

describe('active piece validation after board-changing items', () => {
  it('keeps the piece clear of blocks after + (garbage)', () => {
    const engine = new GameEngine({ mode: 'item', seed: 3 });
    clearBoard(engine);
    fillRows(engine, [BOTTOM, BOTTOM - 1], 4);
    place(engine, 'O', 0, 3, BOTTOM - 4);
    engine.receiveItem('+');
    expect(engine.hasValidActivePiece()).toBe(true);
    expect(activeIsClean(engine)).toBe(true);
  });

  it('keeps the piece clear of blocks after Q (quake)', () => {
    const engine = new GameEngine({ mode: 'item', seed: 3 });
    clearBoard(engine);
    fillRows(engine, [BOTTOM, BOTTOM - 1, BOTTOM - 2], 9);
    place(engine, 'I', 1, 7, BOTTOM - 4);
    for (let i = 0; i < 12; i++) {
      engine.receiveItem('Q');
      expect(engine.hasValidActivePiece()).toBe(true);
      expect(activeIsClean(engine)).toBe(true);
    }
  });

  it('keeps the piece clear of blocks after a field swap', () => {
    const a = new GameEngine({ mode: 'item', seed: 1 });
    const b = new GameEngine({ mode: 'item', seed: 2 });
    clearBoard(a);
    clearBoard(b);
    fillRows(b, [BOTTOM, BOTTOM - 1], 5);
    place(a, 'O', 0, 3, BOTTOM - 2);
    const old = a.replaceBoard(b.board);
    b.replaceBoard(old);
    expect(a.hasValidActivePiece()).toBe(true);
    expect(activeIsClean(a)).toBe(true);
  });
});

describe('item queue', () => {
  it('allows a FIFO queue of eight items and no discard', () => {
    expect(MAX_ITEMS).toBe(8);
    const engine = new GameEngine({ mode: 'item', seed: 4 });
    engine.items = ['+', 'C', 'B', 'R', 'G', 'Q', 'S', 'X'];
    expect(engine.snapshot().slots).toHaveLength(8);
    // Items stay until used: the classic game has no discard action.
    expect(engine.items[0]).toBe('+');
    expect(engine.snapshot().slots).toEqual(['+', 'C', 'B', 'R', 'G', 'Q', 'S', 'X']);
  });
});

describe('hidden buffer lock', () => {
  it('only tops out when the piece locks entirely above the visible field', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 4 });
    const board = createBoard();
    // Support under the T at x = 6, but keep the spawn columns (3..5) free.
    for (let x = 6; x < COLS; x++) board[3][x] = { c: 'J', item: null };
    engine.board = board;
    place(engine, 'T', 0, 6, 1);
    engine.hardDrop();
    engine.drain();
    // Part of the piece locked in the first visible row, so this is not a
    // lock-out and the next spawn still has room.
    expect(engine.board[1][7]).toBeTruthy();
    expect(engine.alive).toBe(true);
  });
});
