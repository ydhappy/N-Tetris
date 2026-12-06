import { describe, expect, it } from 'vitest';
import {
  COLS,
  GameEngine,
  ROWS,
  applyBoardItem,
  compact,
  createBoard,
  lowestFilledRow,
  quake,
  randomClear,
  isSelfItem,
  isOpponentItem,
  ITEM_CODES,
  ITEMS
} from '../src/index.js';
import { Rng } from '../src/index.js';
import { BOTTOM, boardCells, clearBoard, fillRows } from './helpers.js';

const rng = () => new Rng(42);

describe('board item effects', () => {
  it('+ adds two garbage rows', () => {
    const board = createBoard();
    applyBoardItem('+', board, rng());
    expect(board[ROWS - 1].filter(Boolean)).toHaveLength(COLS - 1);
    expect(board[ROWS - 2].filter(Boolean)).toHaveLength(COLS - 1);
    expect(board[ROWS - 1].find((c) => c)?.c).toBe('G');
  });

  it('C removes the lowest filled row', () => {
    const board = createBoard();
    board[ROWS - 1][0] = { c: 'J', item: null };
    board[ROWS - 2][1] = { c: 'J', item: null };
    applyBoardItem('C', board, rng());
    expect(board[ROWS - 1][0]).toBeNull();
    expect(board[ROWS - 1][1]).toBeTruthy();
  });

  it('B clears the densest 4x4 window', () => {
    const board = createBoard();
    for (let y = ROWS - 4; y < ROWS; y++) {
      for (let x = 6; x < 10; x++) board[y][x] = { c: 'J', item: null };
    }
    const before = boardCellsOf(board);
    const res = applyBoardItem('B', board, rng());
    expect(res.changed).toBe(true);
    expect(before - boardCellsOf(board)).toBe(16);
  });

  it('R clears exactly eight cells', () => {
    const board = createBoard();
    for (let y = ROWS - 4; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) board[y][x] = { c: 'J', item: null };
    }
    const before = boardCellsOf(board);
    applyBoardItem('R', board, rng());
    expect(before - boardCellsOf(board)).toBe(8);
  });

  it('G compacts a column to the floor', () => {
    const board = createBoard();
    board[5][0] = { c: 'J', item: null };
    board[9][0] = { c: 'J', item: null };
    compact(board);
    expect(board[ROWS - 1][0]).toBeTruthy();
    expect(board[ROWS - 2][0]).toBeTruthy();
    expect(board[5][0]).toBeNull();
  });

  it('Q shifts every row by one cell', () => {
    const board = createBoard();
    for (let x = 0; x < COLS; x++) board[ROWS - 1][x] = { c: x % 2 ? 'J' : 'L', item: null };
    const before = board[ROWS - 1].map((c) => (c ? c.c : '.')).join('');
    quake(board, rng());
    const after = board[ROWS - 1].map((c) => (c ? c.c : '.')).join('');
    expect(after).not.toBe(before);
    expect(after.split('').sort().join('')).toBe(before.split('').sort().join(''));
  });

  it('lowestFilledRow finds the bottom-most block', () => {
    const board = createBoard();
    board[10][2] = { c: 'J', item: null };
    board[15][4] = { c: 'J', item: null };
    expect(lowestFilledRow(board)).toBe(15);
  });

  it('randomClear removes at most the available cells', () => {
    const board = createBoard();
    board[ROWS - 1][0] = { c: 'J', item: null };
    expect(randomClear(board, 8, rng())).toBe(1);
  });
});

describe('engine item queue', () => {
  it('collects item blocks from cleared rows into the FIFO queue', () => {
    const engine = new GameEngine({ mode: 'item', seed: 11 });
    const board = createBoard();
    for (let x = 0; x < COLS - 1; x++) board[BOTTOM][x] = { c: 'J', item: null };
    board[BOTTOM][4] = { c: 'J', item: 'B' };
    board[BOTTOM][0] = { c: 'J', item: '+' };
    engine.board = board;
    engine.active = { type: 'I', rot: 1, x: 7, y: BOTTOM - 3 };
    engine.hardDrop();
    engine.drain();
    expect(engine.items).toEqual(['+', 'B']);
  });

  it('uses the leftmost item first and clears it from the queue', () => {
    const engine = new GameEngine({ mode: 'item', seed: 11 });
    engine.items = ['C', 'R'];
    const res = engine.useItem(0, true);
    expect(res.ok).toBe(true);
    expect(res.code).toBe('C');
    expect(engine.items).toEqual(['R']);
  });

  it('X on self cleanses pending garbage', () => {
    const engine = new GameEngine({ mode: 'item', seed: 11 });
    engine.items = ['X'];
    engine.receiveGarbage(5);
    const res = engine.useItem(0, true);
    expect(res.ok).toBe(true);
    expect(engine.pendingGarbage).toBe(0);
  });

  it('X on an opponent clears their queue', () => {
    const engine = new GameEngine({ mode: 'item', seed: 11 });
    engine.items = ['C', 'R'];
    engine.receiveItem('X');
    expect(engine.items).toEqual([]);
  });

  it('classifies every item as self-only or opponent-targeted', () => {
    for (const code of ITEM_CODES) {
      const self = isSelfItem(code);
      const opponent = isOpponentItem(code);
      expect(self !== opponent).toBe(true);
      expect(['self', 'opponent']).toContain(ITEMS[code].target);
    }
    // Helpful board fixes fire on my own field the moment the slot is pressed.
    expect(isSelfItem('C')).toBe(true);
    expect(isSelfItem('R')).toBe(true);
    expect(isSelfItem('G')).toBe(true);
    expect(isSelfItem('X')).toBe(true);
    // Attacks (and the field swap) need an opponent board.
    expect(isOpponentItem('+')).toBe(true);
    expect(isOpponentItem('B')).toBe(true);
    expect(isOpponentItem('Q')).toBe(true);
    expect(isOpponentItem('S')).toBe(true);
  });

  it('refuses to fire an attack item on my own board', () => {
    const engine = new GameEngine({ mode: 'item', seed: 11 });
    engine.items = ['+', 'C'];
    const res = engine.useItem(0, true);
    expect(res.ok).toBe(false);
    expect(engine.items).toEqual(['+', 'C']);
    // It still works as an outgoing attack.
    const out = engine.useItem(0, false);
    expect(out.ok).toBe(true);
    expect(out.outgoing?.code).toBe('+');
    expect(engine.items).toEqual(['C']);
  });

  it('refuses to send a self-only item at an opponent', () => {
    const engine = new GameEngine({ mode: 'item', seed: 11 });
    engine.items = ['C'];
    const out = engine.useItem(0, false);
    expect(out.ok).toBe(false);
    expect(engine.items).toEqual(['C']);
  });

  it('rejects items in normal mode', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 11 });
    engine.items = ['C'];
    expect(engine.useItem(0, true).ok).toBe(false);
  });

  it('swaps boards through replaceBoard', () => {
    const a = new GameEngine({ mode: 'item', seed: 1 });
    const b = new GameEngine({ mode: 'item', seed: 2 });
    clearBoard(a);
    fillRows(b, [BOTTOM]);
    a.board[BOTTOM][0] = { c: 'L', item: null };

    const aOld = a.replaceBoard(b.board);
    b.replaceBoard(aOld);
    // a received b's board, b received a's board
    expect(a.board[BOTTOM][0]).toEqual({ c: 'J', item: null });
    expect(a.board[BOTTOM].filter(Boolean)).toHaveLength(COLS);
    expect(b.board[BOTTOM][0]).toEqual({ c: 'L', item: null });
  });
});

function boardCellsOf(board: ReturnType<typeof createBoard>): number {
  let n = 0;
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (board[y][x]) n++;
  return n;
}

// keep the helper import used
void boardCells;
