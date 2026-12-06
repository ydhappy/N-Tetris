import { describe, expect, it } from 'vitest';
import {
  MAX_RP,
  RANKS,
  RANK_THRESHOLDS,
  applyMatchResult,
  createRankState,
  rankForRp,
  rankIndexForRp,
  rankProgress,
  rpForMatch,
  sanitizeRankState
} from '../src/index.js';

describe('company rank ladder', () => {
  it('starts at 수습사원 and reaches 회장 at the top threshold', () => {
    expect(rankForRp(0)).toBe('수습사원');
    expect(rankForRp(RANK_THRESHOLDS[0])).toBe(RANKS[0]);
    expect(rankForRp(RANK_THRESHOLDS[RANKS.length - 1])).toBe('회장');
    expect(rankForRp(MAX_RP)).toBe('회장');
    expect(RANK_THRESHOLDS).toHaveLength(RANKS.length);
  });

  it('walks the ladder in order without skipping', () => {
    let previous = -1;
    for (const threshold of RANK_THRESHOLDS) {
      const index = rankIndexForRp(threshold);
      expect(index).toBe(previous + 1);
      previous = index;
    }
  });

  it('reports progress inside the current rank', () => {
    const progress = rankProgress(120);
    expect(progress.name).toBe('사원');
    expect(progress.nextName).toBe('주임');
    expect(progress.ratio).toBe(0);
    const mid = rankProgress(210);
    expect(mid.ratio).toBeGreaterThan(0);
    expect(mid.ratio).toBeLessThan(1);
    expect(rankProgress(MAX_RP).ratio).toBe(1);
  });
});

describe('RP calculation', () => {
  it('awards a win and subtracts a loss', () => {
    expect(rpForMatch({ won: true, lines: 0 })).toBeGreaterThan(0);
    expect(rpForMatch({ won: false, lines: 0 })).toBeLessThan(0);
    expect(rpForMatch({ won: true, lines: 40, placement: 1, players: 6 })).toBeGreaterThan(
      rpForMatch({ won: true, lines: 0 })
    );
  });

  it('promotes on the threshold and demotes on a drop', () => {
    const nearPromotion = { ...createRankState(), rp: 115 };
    const win = applyMatchResult(nearPromotion, { won: true, lines: 1 });
    expect(win.promoted).toBe(true);
    expect(win.before).toBe('수습사원');
    expect(win.after).toBe('사원');

    const nearDemotion = { ...createRankState(), rp: 124 };
    const loss = applyMatchResult(nearDemotion, { won: false, lines: 0 });
    expect(loss.demoted).toBe(true);
    expect(loss.after).toBe('수습사원');
  });

  it('never drops below zero RP', () => {
    const result = applyMatchResult({ ...createRankState(), rp: 2 }, { won: false, lines: 0 });
    expect(result.rp).toBe(0);
    expect(result.demoted).toBe(false);
  });

  it('counts wins, losses, games and lines', () => {
    let state = createRankState();
    state = applyMatchResult(state, { won: true, lines: 12 }).state;
    state = applyMatchResult(state, { won: false, lines: 3 }).state;
    expect(state.wins).toBe(1);
    expect(state.losses).toBe(1);
    expect(state.games).toBe(2);
    expect(state.lines).toBe(15);
  });
});

describe('rank state sanitising', () => {
  it('repairs corrupted storage values', () => {
    const state = sanitizeRankState({ rp: -50, wins: 'many', losses: 2.7, lines: Infinity });
    expect(state.rp).toBe(0);
    expect(state.wins).toBe(0);
    expect(state.losses).toBe(2);
    expect(state.lines).toBe(0);
    expect(sanitizeRankState('nope')).toEqual(createRankState());
  });
});
