import { describe, expect, it } from 'vitest';
import { createBoard, detectTSpin } from '../src/index.js';
import type { ActivePiece } from '../src/index.js';

function boardWith(cells: Array<[number, number]>) {
  const board = createBoard();
  for (const [y, x] of cells) board[y][x] = { c: 'J', item: null };
  return board;
}

const piece: ActivePiece = { type: 'T', rot: 0, x: 3, y: 5 };

describe('T-spin detection (3-corner rule)', () => {
  it('returns null when the last action was not a rotation', () => {
    const board = boardWith([[5, 3], [5, 5], [7, 3]]);
    expect(detectTSpin(board, piece, false, 0)).toBeNull();
  });

  it('returns null with only two corners blocked', () => {
    const board = boardWith([[5, 3], [5, 5]]);
    expect(detectTSpin(board, piece, true, 0)).toBeNull();
  });

  it('detects a full T-spin when both front corners are blocked', () => {
    const board = boardWith([[5, 3], [5, 5], [7, 3]]);
    const res = detectTSpin(board, piece, true, 0);
    expect(res).not.toBeNull();
    expect(res!.mini).toBe(false);
    expect(res!.corners).toBe(3);
  });

  it('detects a mini T-spin when only one front corner is blocked', () => {
    const board = boardWith([[5, 3], [7, 3], [7, 5]]);
    const res = detectTSpin(board, piece, true, 0);
    expect(res!.mini).toBe(true);
  });

  it('promotes a mini spin to full when the last kick offset was used', () => {
    const board = boardWith([[5, 3], [7, 3], [7, 5]]);
    const res = detectTSpin(board, piece, true, 4);
    expect(res!.mini).toBe(false);
  });

  it('counts out-of-bounds cells as blocked', () => {
    const board = createBoard();
    const cornered: ActivePiece = { type: 'T', rot: 0, x: -1, y: 5 };
    // centre is column 0, so both left corners sit outside the board
    board[5][1] = { c: 'J', item: null };
    const res = detectTSpin(board, cornered, true, 0);
    expect(res).not.toBeNull();
    expect(res!.corners).toBe(3);
  });

  it('ignores non-T pieces', () => {
    const board = boardWith([[5, 3], [5, 5], [7, 3]]);
    expect(detectTSpin(board, { ...piece, type: 'S' }, true, 0)).toBeNull();
  });
});
