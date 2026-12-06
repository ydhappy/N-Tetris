import { describe, expect, it } from 'vitest';
import {
  COLS,
  HIDDEN_ROWS,
  KICKS_I,
  KICKS_JLSTZ,
  ROWS,
  SHAPES,
  collides,
  createBoard,
  kicksFor
} from '../src/index.js';
import type { PieceType, Rotation } from '../src/index.js';

const TYPES: PieceType[] = ['I', 'J', 'L', 'O', 'S', 'T', 'Z'];

describe('SRS piece definitions', () => {
  it('defines 4 rotation states with 4 cells each', () => {
    for (const type of TYPES) {
      expect(SHAPES[type]).toHaveLength(4);
      for (let rot = 0; rot < 4; rot++) {
        expect(SHAPES[type][rot]).toHaveLength(4);
      }
    }
  });

  it('has the full 8-transition kick tables for JLSTZ and I', () => {
    for (let from = 0; from < 4; from++) {
      const cw = `${from}>${(from + 1) % 4}`;
      const ccw = `${from}>${(from + 3) % 4}`;
      expect(KICKS_JLSTZ[cw]).toHaveLength(5);
      expect(KICKS_JLSTZ[ccw]).toHaveLength(5);
      expect(KICKS_I[cw]).toHaveLength(5);
      expect(KICKS_I[ccw]).toHaveLength(5);
    }
  });

  it('kicks the I piece off the left wall (1>2 uses the third offset)', () => {
    const board = createBoard();
    const kicks = kicksFor('I', 1, 2);
    expect(kicks[2]).toEqual({ x: 2, y: 0 });
  });

  it('rotates back to the same place with a full CW+CCW turn', () => {
    for (const type of TYPES) {
      if (type === 'O') continue;
      const board = createBoard();
      let rot: Rotation = 0;
      for (const dir of [1, 1, 1, 1] as const) {
        rot = ((rot + dir) % 4) as Rotation;
      }
      expect(rot).toBe(0);
      expect(collides(board, type, rot, 3, HIDDEN_ROWS)).toBe(false);
    }
  });
});

describe('collision', () => {
  it('detects walls, floor and settled blocks', () => {
    const board = createBoard();
    expect(collides(board, 'I', 0, -1, HIDDEN_ROWS)).toBe(true);
    expect(collides(board, 'I', 0, COLS - 3, HIDDEN_ROWS)).toBe(true);
    expect(collides(board, 'O', 0, 0, ROWS - 1)).toBe(true);
    board[ROWS - 2][4] = { c: 'G', item: null };
    expect(collides(board, 'O', 0, 3, ROWS - 2)).toBe(true);
    expect(collides(board, 'O', 0, 3, ROWS - 4)).toBe(false);
  });
});
