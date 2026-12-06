import { baseAttack, cancelGarbage } from './garbage.js';

/**
 * Classic Netmarble Tetris scoring — 1점 시작 체계.
 *
 * Cleared lines are the ONLY source of points: soft drop, hard drop and the
 * piece's fall distance never score.
 *
 * Point table:
 *   1 line = 1, 2 lines = 3, 3 lines = 5, 4 lines = 10.
 * The level changes fall speed only, never the point value.
 *
 * Consecutive 4-line clears (연속 테트리스) earn a growing bonus:
 *   second tetris in a row +5, third +10, fourth +15, ... (+5 × (streak - 1))
 * Any other clear, or a piece that clears nothing, breaks the streak.
 */
export interface ClearEvaluation {
  points: number;
  /** Extra streak bonus included in `points` (0 for a lone tetris). */
  bonus: number;
  /** Consecutive 4-line clears including this one (0 when not a tetris). */
  streak: number;
  /** Garbage lines this clear sends (3 lines -> 1, 4 lines -> 3). */
  attack: number;
  label: string;
  lines: number;
}

export const LINE_POINTS: readonly number[] = [0, 1, 3, 5, 10];
export const TETRIS_STREAK_BONUS = 5;

const LINE_LABELS = ['', 'SINGLE', 'DOUBLE', 'TRIPLE', 'TETRIS'];

export function evaluateClear(lines: number, streak = 0): ClearEvaluation {
  const count = Math.max(0, Math.min(4, Math.floor(lines)));
  const base = LINE_POINTS[count] ?? 0;
  const tetrisStreak = count === 4 ? Math.max(1, Math.floor(streak) || 1) : 0;
  const bonus = tetrisStreak >= 2 ? TETRIS_STREAK_BONUS * (tetrisStreak - 1) : 0;
  const label =
    count === 4 && tetrisStreak >= 2 ? `TETRIS ×${tetrisStreak} +${bonus}` : (LINE_LABELS[count] ?? '');
  return {
    points: base + bonus,
    bonus,
    streak: tetrisStreak,
    attack: baseAttack(count),
    label,
    lines: count
  };
}

export { baseAttack, cancelGarbage };

/** Attack table in a UI friendly shape (used by the client help panel). */
export function attackTableRows(): Array<{ label: string; attack: number }> {
  return [
    { label: '1줄', attack: 0 },
    { label: '2줄', attack: 1 },
    { label: '3줄', attack: 1 },
    { label: '4줄 (테트리스)', attack: 3 }
  ];
}
