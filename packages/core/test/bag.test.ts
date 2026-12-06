import { describe, expect, it } from 'vitest';
import { BagRandomizer, GameEngine, Rng } from '../src/index.js';

describe('7-bag randomizer', () => {
  it('yields every tetromino once per bag', () => {
    const bag = new BagRandomizer(new Rng(12345));
    const seen: string[] = [];
    for (let i = 0; i < 70; i++) seen.push(bag.next());

    for (let bag = 0; bag < 10; bag++) {
      const chunk = seen.slice(bag * 7, bag * 7 + 7).sort().join('');
      expect(chunk).toBe('IJLOSTZ');
    }
  });

  it('is deterministic for a given seed', () => {
    const a = new GameEngine({ mode: 'normal', seed: 777 });
    const b = new GameEngine({ mode: 'normal', seed: 777 });
    const seqA: string[] = [];
    const seqB: string[] = [];
    for (let i = 0; i < 21; i++) {
      seqA.push(a.queue.shift() as string);
      seqB.push(b.queue.shift() as string);
    }
    expect(seqA).toEqual(seqB);
  });

  it('produces different sequences for different seeds', () => {
    const a = new GameEngine({ mode: 'normal', seed: 1 });
    const b = new GameEngine({ mode: 'normal', seed: 2 });
    const seqA: string[] = [];
    const seqB: string[] = [];
    for (let i = 0; i < 21; i++) {
      seqA.push(a.queue.shift() as string);
      seqB.push(b.queue.shift() as string);
    }
    expect(seqA).not.toEqual(seqB);
  });
});

describe('spawn', () => {
  it('spawns at the top of the visible field', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 5 });
    expect(engine.active).not.toBeNull();
    expect(engine.active!.y).toBeGreaterThanOrEqual(0);
    expect(engine.active!.x).toBe(3);
    expect(engine.queue.length).toBeGreaterThanOrEqual(5);
  });

  it('keeps a 5+ next queue at all times', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 9 });
    for (let i = 0; i < 30; i++) {
      engine.hardDrop();
      expect(engine.queue.length).toBeGreaterThanOrEqual(5);
    }
  });
});
