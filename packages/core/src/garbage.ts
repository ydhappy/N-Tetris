import type { TSpinResult } from './types.js';

/**
 * Netmarble style garbage attack table.
 * `lines` is the number of cleared lines, `tspin` the T-spin classification.
 */
export interface AttackRule {
  lines: number;
  attack: number;
  label: string;
}

export const ATTACK_TABLE: Record<string, number> = {
  single: 0,
  double: 1,
  triple: 1,
  tetris: 3,
  'tspin-single': 2,
  'tspin-double': 4,
  'tspin-triple': 6,
  'tspin-mini': 1
};

/** Attack sent for a clear, before B2B and combo bonuses. */
export function baseAttack(lines: number, tspin: TSpinResult | null): number {
  if (tspin) {
    if (tspin.mini) return ATTACK_TABLE['tspin-mini'];
    if (lines >= 3) return ATTACK_TABLE['tspin-triple'];
    if (lines === 2) return ATTACK_TABLE['tspin-double'];
    if (lines === 1) return ATTACK_TABLE['tspin-single'];
    return 0;
  }
  if (lines >= 4) return ATTACK_TABLE.tetris;
  if (lines === 3) return ATTACK_TABLE.triple;
  if (lines === 2) return ATTACK_TABLE.double;
  return 0;
}

/** Extra garbage from a combo chain (2nd consecutive clear onwards, max +4). */
export function comboBonus(combo: number): number {
  if (combo < 2) return 0;
  return Math.min(4, combo - 1);
}

/**
 * Incoming garbage is cancelled by outgoing attack first; whatever is left is
 * either sent to the opponent (`outgoing`) or kept in the queue (`pending`).
 */
export function cancelGarbage(
  pending: number,
  attack: number
): { pending: number; outgoing: number } {
  const cancelled = Math.min(pending, attack);
  return { pending: pending - cancelled, outgoing: attack - cancelled };
}
