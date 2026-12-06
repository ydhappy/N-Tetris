import { describe, expect, it } from 'vitest';
import { GameEngine, evaluateClear } from '../src/index.js';
import { BOTTOM, clearBoard, fillRows, place } from './helpers.js';

describe('classic Netmarble line clear scoring', () => {
  it('scores single / double / triple / tetris starting from 1 point', () => {
    expect(evaluateClear(1).points).toBe(1);
    expect(evaluateClear(2).points).toBe(3);
    expect(evaluateClear(3).points).toBe(5);
    expect(evaluateClear(4).points).toBe(10);
    // A piece that clears nothing never scores.
    expect(evaluateClear(0).points).toBe(0);
  });

  it('awards a growing +5 bonus for consecutive tetrises', () => {
    expect(evaluateClear(4, 1).points).toBe(10);
    expect(evaluateClear(4, 2).points).toBe(15); // +5
    expect(evaluateClear(4, 3).points).toBe(20); // +10
    expect(evaluateClear(4, 2).bonus).toBe(5);
    expect(evaluateClear(4, 2).label).toContain('×2');
    // A non-tetris clear breaks the streak, so it never earns the bonus.
    expect(evaluateClear(3, 2).points).toBe(5);
  });

  it('follows the classic Netmarble garbage table', () => {
    expect(evaluateClear(1).attack).toBe(0);
    expect(evaluateClear(2).attack).toBe(1);
    expect(evaluateClear(3).attack).toBe(1);
    expect(evaluateClear(4).attack).toBe(3);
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
    expect(engine.score - before).toBe(10); // 1점 체계: 테트리스 10점, 드롭은 0점
    const clear = evs.find((e) => e.type === 'clear');
    expect(clear && clear.type === 'clear' && clear.lines).toBe(4);
    const attack = evs.find((e) => e.type === 'attack');
    expect(attack && attack.type === 'attack' && attack.amount).toBe(3);
  });

  it('clears three rows and sends 1 garbage', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 3 });
    fillRows(engine, [BOTTOM - 2, BOTTOM - 1, BOTTOM], 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);
    engine.hardDrop();
    const evs = engine.drain();
    expect(engine.lines).toBe(3);
    const attack = evs.find((e) => e.type === 'attack');
    expect(attack && attack.type === 'attack' && attack.amount).toBe(1);
  });

  it('keeps a combo counter but adds no combo bonus', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 3 });

    fillRows(engine, [BOTTOM], 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);
    engine.hardDrop();
    engine.drain();
    expect(engine.combo).toBe(1);

    fillRows(engine, [BOTTOM], 9);
    place(engine, 'I', 1, 7, BOTTOM - 3);
    const scoreBefore = engine.score;
    engine.hardDrop();
    const evs = engine.drain();
    expect(engine.combo).toBe(2);
    // One line sends nothing and the combo never turns into extra garbage.
    expect(evs.find((e) => e.type === 'attack')).toBeUndefined();
    // Only the single-line clear points (1점 체계) are awarded.
    expect(engine.score - scoreBefore).toBe(1);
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
