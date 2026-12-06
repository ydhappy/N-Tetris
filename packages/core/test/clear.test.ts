import { describe, expect, it } from 'vitest';
import { GameEngine, evaluateClear } from '../src/index.js';
import type { TSpinResult } from '../src/index.js';
import { BOTTOM, clearBoard, fillRows, place } from './helpers.js';

const FULL: TSpinResult = { mini: false, corners: 3 };
const MINI: TSpinResult = { mini: true, corners: 3 };

describe('line clear scoring', () => {
  it('scores single / double / triple / tetris', () => {
    expect(evaluateClear(1, null, false).points).toBe(100);
    expect(evaluateClear(2, null, false).points).toBe(300);
    expect(evaluateClear(3, null, false).points).toBe(500);
    expect(evaluateClear(4, null, false).points).toBe(800);
  });

  it('follows the Netmarble garbage table', () => {
    expect(evaluateClear(1, null, false).attack).toBe(0);
    expect(evaluateClear(2, null, false).attack).toBe(1);
    expect(evaluateClear(3, null, false).attack).toBe(1);
    expect(evaluateClear(4, null, false).attack).toBe(3);
    expect(evaluateClear(1, FULL, false).attack).toBe(2);
    expect(evaluateClear(2, FULL, false).attack).toBe(4);
    expect(evaluateClear(3, FULL, false).attack).toBe(6);
    expect(evaluateClear(1, MINI, false).attack).toBe(1);
  });

  it('rewards T-spins and marks them difficult', () => {
    const tss = evaluateClear(1, FULL, false);
    const tsd = evaluateClear(2, FULL, false);
    const tst = evaluateClear(3, FULL, false);
    expect([tss.points, tsd.points, tst.points]).toEqual([800, 1200, 1600]);
    expect(tsd.difficult).toBe(true);
    expect(tss.label).toBe('T-SPIN SINGLE');
  });

  it('applies the back-to-back bonus', () => {
    const b2bTetris = evaluateClear(4, null, true);
    expect(b2bTetris.points).toBe(1200);
    expect(b2bTetris.attack).toBe(4);
    expect(b2bTetris.label).toContain('B2B');
  });
});

describe('engine line clears', () => {
  it('clears four rows with a vertical I piece and sends 3 garbage', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 3 });
    const rows = [BOTTOM - 3, BOTTOM - 2, BOTTOM - 1, BOTTOM];
    fillRows(engine, rows, 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);

    const before = engine.score;
    engine.hardDrop();
    const evs = engine.drain();

    expect(engine.lines).toBe(4);
    expect(engine.score - before).toBe(800 + 0); // no drop distance from y
    const clear = evs.find((e) => e.type === 'clear');
    expect(clear && clear.type === 'clear' && clear.lines).toBe(4);
    const attack = evs.find((e) => e.type === 'attack');
    expect(attack && attack.type === 'attack' && attack.amount).toBe(3);
    expect(engine.b2b).toBe(true);
  });

  it('tracks combo and adds a combo attack bonus', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 3 });

    fillRows(engine, [BOTTOM], 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);
    engine.hardDrop();
    engine.drain();
    expect(engine.combo).toBe(1);

    fillRows(engine, [BOTTOM], 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);
    engine.hardDrop();
    const evs = engine.drain();
    expect(engine.combo).toBe(2);
    const attack = evs.find((e) => e.type === 'attack');
    expect(attack && attack.type === 'attack' && attack.amount).toBe(1);
  });

  it('resets the combo on a lock without a clear', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 3 });
    fillRows(engine, [BOTTOM], 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);
    engine.hardDrop();
    engine.drain();
    expect(engine.combo).toBe(1);

    clearBoard(engine);
    place(engine, 'O', 0, 0, BOTTOM - 1);
    engine.hardDrop();
    engine.drain();
    expect(engine.combo).toBe(0);
  });

  it('levels up every 10 lines', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 3 });
    for (let i = 0; i < 3; i++) {
      fillRows(engine, [BOTTOM - 3, BOTTOM - 2, BOTTOM - 1, BOTTOM], 9);
      place(engine, 'I', 1, 7, BOTTOM - 3);
      engine.hardDrop();
      engine.drain();
    }
    expect(engine.lines).toBe(12);
    expect(engine.level).toBe(2);
  });
});
