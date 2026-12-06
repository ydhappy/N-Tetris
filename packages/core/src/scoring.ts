import { baseAttack, cancelGarbage } from './garbage.js';

/**
 * Classic Netmarble Tetris scoring.
 *
 * Cleared lines are the ONLY source of points: soft drop, hard drop and the
 * piece's fall distance never score. There is no T-spin bonus, no
 * back-to-back multiplier and no combo multiplier. Levels multiply the
 * line-clear points exactly like the original arcade rule.
 */
export interface ClearEvaluation {
  points: number;
  /** Garbage lines this clear sends (3 lines -> 1, 4 lines -> 3). */
  attack: number;
  label: string;
  lines: number;
}

const LINE_POINTS = [0, 100, 300, 500, 800];
const LINE_LABELS = ['', 'SINGLE', 'DOUBLE', 'TRIPLE', 'TETRIS'];

export function evaluateClear(lines: number): ClearEvaluation {
  const count = Math.max(0, Math.min(4, Math.floor(lines)));
  return {
    points: LINE_POINTS[count] ?? 0,
    attack: baseAttack(count),
    label: LINE_LABELS[count] ?? '',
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
