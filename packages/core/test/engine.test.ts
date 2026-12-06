import { describe, expect, it } from 'vitest';
import {
  AiController,
  GameEngine,
  HIDDEN_ROWS,
  ROWS,
  createBoard,
  decodeBoard
} from '../src/index.js';
import { BOTTOM, boardCells, clearBoard, fillRows, fullRows, maxHeight, place } from './helpers.js';

describe('lock delay', () => {
  it('locks about 500ms after touching the floor', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 4 });
    clearBoard(engine);
    place(engine, 'O', 0, 3, ROWS - 2);

    let lockedAt = -1;
    for (let frame = 0; frame < 100; frame++) {
      const before = engine.active;
      engine.tick(16);
      if (engine.active !== before) {
        lockedAt = (frame + 1) * 16;
        break;
      }
    }
    expect(lockedAt).toBeGreaterThan(300);
    expect(lockedAt).toBeLessThan(800);
  });

  it('does not lock while the piece can still fall', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 4 });
    clearBoard(engine);
    place(engine, 'O', 0, 3, HIDDEN_ROWS);
    const before = engine.active;
    for (let i = 0; i < 10; i++) engine.tick(16);
    expect(engine.active).toBe(before);
    expect(engine.board[BOTTOM][3]).toBeNull();
  });

  it('resets the lock timer on a successful move', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 4 });
    clearBoard(engine);
    place(engine, 'O', 0, 3, ROWS - 2);
    for (let i = 0; i < 20; i++) engine.tick(16); // ~320ms, still on the floor
    expect(engine.active).toBeTruthy();
    engine.move(1);
    for (let i = 0; i < 20; i++) engine.tick(16);
    // after the reset it should still be alive (500ms counted from the move)
    expect(engine.active).toBeTruthy();
  });
});

describe('classic rules (no hold)', () => {
  it('has no hold slot or hold API at all', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 8 });
    expect('holdPiece' in engine).toBe(false);
    expect('hold' in engine).toBe(false);
    expect('discardItem' in engine).toBe(false);

    const snap = engine.snapshot();
    expect(snap).not.toHaveProperty('hold');
    expect(snap).not.toHaveProperty('canHold');
    expect(snap).not.toHaveProperty('b2b');
  });
});

describe('drops never score', () => {
  it('hard drop adds 0 points (line clears are the only score)', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 6 });
    clearBoard(engine);
    engine.hardDrop();
    expect(engine.score).toBe(0);
  });

  it('soft drop adds 0 points', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 6 });
    clearBoard(engine);
    engine.softDrop();
    engine.softDrop();
    engine.softDrop();
    expect(engine.score).toBe(0);
  });

  it('only a cleared line moves the score', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 6 });
    clearBoard(engine);
    fillRows(engine, [BOTTOM], 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);
    engine.hardDrop();
    engine.drain();
    expect(engine.score).toBe(1);
  });
});

describe('max combo', () => {
  it('tracks the highest combo of consecutive line-clearing locks', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 31 });
    expect(engine.maxCombo).toBe(0);

    for (let i = 0; i < 3; i++) {
      fillRows(engine, [BOTTOM], 9);
      place(engine, 'I', 1, 7, BOTTOM - 3);
      engine.hardDrop();
      engine.drain();
    }
    expect(engine.combo).toBe(3);
    expect(engine.maxCombo).toBe(3);
    expect(engine.snapshot().maxCombo).toBe(3);

    // A piece that clears nothing breaks the chain but not the record.
    clearBoard(engine);
    place(engine, 'O', 0, 0, BOTTOM - 1);
    engine.hardDrop();
    engine.drain();
    expect(engine.combo).toBe(0);
    expect(engine.maxCombo).toBe(3);
  });
});

describe('top out', () => {
  it('ends the game when the new piece cannot spawn', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 12 });
    const board = createBoard();
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < 10; x++) {
        if (x !== 9) board[y][x] = { c: 'J', item: null };
      }
    }
    engine.board = board;
    engine.active = { type: 'I', rot: 0, x: 3, y: 8 };
    engine.hardDrop();
    engine.drain();
    expect(engine.alive).toBe(false);
  });
});

describe('snapshot', () => {
  it('encodes and decodes the board losslessly', () => {
    const engine = new GameEngine({ mode: 'item', seed: 21 });
    fillRows(engine, [BOTTOM], 4);
    engine.board[BOTTOM][4] = { c: 'T', item: 'G' };

    const snap = engine.snapshot();
    expect(snap.board).toHaveLength(ROWS);
    expect(snap.board[0]).toHaveLength(10);

    const decoded = decodeBoard(snap.board, snap.boardItems);
    expect(decoded[BOTTOM][0]).toEqual({ c: 'J', item: null });
    expect(decoded[BOTTOM][4]).toEqual({ c: 'T', item: 'G' });
    expect(decoded[0][0]).toBeNull();
  });
});

describe('garbage queue', () => {
  it('applies pending garbage on the next lock', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 15 });
    engine.receiveGarbage(2);
    expect(engine.pendingGarbage).toBe(2);

    clearBoard(engine);
    place(engine, 'O', 0, 0, BOTTOM - 1);
    engine.hardDrop();
    engine.drain();

    expect(engine.pendingGarbage).toBe(0);
    expect(engine.board[BOTTOM].filter(Boolean)).toHaveLength(9);
  });

  it('cancels incoming garbage with a big attack', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 15 });
    engine.receiveGarbage(2);
    fillRows(engine, [BOTTOM - 3, BOTTOM - 2, BOTTOM - 1, BOTTOM], 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);
    engine.hardDrop();
    const evs = engine.drain();
    expect(engine.pendingGarbage).toBe(0);
    const attack = evs.find((e) => e.type === 'attack');
    expect(attack && attack.type === 'attack' && attack.amount).toBe(1);
  });

  it('3-line clear sends 1 garbage line', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 15 });
    fillRows(engine, [BOTTOM - 2, BOTTOM - 1, BOTTOM], 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);
    engine.hardDrop();
    const evs = engine.drain();
    const attack = evs.find((e) => e.type === 'attack');
    expect(attack && attack.type === 'attack' && attack.amount).toBe(1);
  });
});

describe('AI opponent', () => {
  it('clears lines and keeps the stack low', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 99 });
    const ai = new AiController(engine, { thinkMs: 60, moveMs: 20, mistakeChance: 0 });

    let fullRowsSeen = 0;
    for (let step = 0; step < 60 * 90; step++) {
      ai.update(16);
      engine.tick(16);
      engine.drain();
      fullRowsSeen += fullRows(engine);
      if (!engine.alive) break;
    }

    expect(engine.alive).toBe(true);
    expect(engine.lines).toBeGreaterThan(10);
    expect(fullRowsSeen).toBe(0);
    expect(maxHeight(engine)).toBeLessThan(16);
    expect(boardCells(engine)).toBeGreaterThan(0);
  });
});
