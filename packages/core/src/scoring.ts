import { baseAttack, comboBonus } from './garbage.js';
import type { TSpinResult } from './types.js';

export interface ClearEvaluation {
  points: number;
  /** Garbage this clear sends before combo bonus (already includes B2B). */
  attack: number;
  label: string;
  /** Counts for back-to-back purposes (Tetris / T-spin line clears). */
  difficult: boolean;
  tspin: TSpinResult | null;
}

const LINE_POINTS = [0, 100, 300, 500, 800];

/**
 * Guideline style scoring plus the Netmarble attack table.
 * Level scaling happens in the engine so this stays pure and testable.
 */
export function evaluateClear(
  lines: number,
  tspin: TSpinResult | null,
  b2b: boolean
): ClearEvaluation {
  let points = 0;
  let label = '';
  let difficult = false;

  if (tspin) {
    if (tspin.mini) {
      points = lines >= 2 ? 400 : 200;
      label = lines >= 2 ? 'T-SPIN MINI DOUBLE' : 'T-SPIN MINI';
      difficult = false;
    } else {
      difficult = true;
      if (lines >= 3) {
        points = 1600;
        label = 'T-SPIN TRIPLE';
      } else if (lines === 2) {
        points = 1200;
        label = 'T-SPIN DOUBLE';
      } else if (lines === 1) {
        points = 800;
        label = 'T-SPIN SINGLE';
      } else {
        points = 400;
        label = 'T-SPIN';
      }
    }
  } else {
    points = LINE_POINTS[Math.min(lines, 4)] ?? 800;
    if (lines >= 4) {
      label = 'TETRIS';
      difficult = true;
    } else if (lines === 3) {
      label = 'TRIPLE';
    } else if (lines === 2) {
      label = 'DOUBLE';
    } else if (lines === 1) {
      label = 'SINGLE';
    }
  }

  let attack = baseAttack(lines, tspin);

  if (difficult && b2b) {
    points = Math.floor(points * 1.5);
    attack += 1;
    label = `B2B ${label}`;
  }

  return { points, attack, label, difficult, tspin };
}

/** Points added by a combo chain, excluding the base clear points. */
export function comboScores(combo: number, level: number): number {
  if (combo < 2) return 0;
  return 50 * (combo - 1) * level;
}

export { comboBonus };

/** Attack table in a UI friendly shape (used by the client help panel). */
export function attackTableRows(): Array<{ label: string; attack: number }> {
  return [
    { label: '2줄', attack: 1 },
    { label: '3줄', attack: 1 },
    { label: '4줄 (테트리스)', attack: 3 },
    { label: 'T-스핀 싱글', attack: 2 },
    { label: 'T-스핀 더블', attack: 4 },
    { label: 'T-스핀 트리플', attack: 6 },
    { label: 'T-스핀 미니', attack: 1 },
    { label: 'B2B', attack: 1 },
    { label: '콤보 보너스', attack: 4 }
  ];
}
