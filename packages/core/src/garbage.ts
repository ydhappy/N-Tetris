/**
 * Classic Netmarble Tetris garbage attack table.
 *
 * The classic game has no T-spin / back-to-back / combo multipliers: the only
 * thing that sends garbage is the number of lines cleared in one lock.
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
  tetris: 3
};

/** Attack sent for a clear: 3 lines -> 1, 4 lines -> 3. */
export function baseAttack(lines: number): number {
  if (lines >= 4) return ATTACK_TABLE.tetris;
  if (lines === 3) return ATTACK_TABLE.triple;
  if (lines === 2) return ATTACK_TABLE.double;
  return ATTACK_TABLE.single;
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
