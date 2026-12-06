import type { ActivePiece, Board, TSpinResult } from './types.js';
import { COLS, ROWS } from './types.js';

/** Front corners per rotation state (where the T points). */
const FRONT_CORNERS: Record<number, Array<[number, number]>> = {
  0: [[-1, -1], [1, -1]],
  1: [[1, -1], [1, 1]],
  2: [[-1, 1], [1, 1]],
  3: [[-1, -1], [-1, 1]]
};

/**
 * Classic 3-corner T-spin rule.
 *
 * - Requires the last successful action to be a rotation.
 * - Three or four of the four cells around the T centre must be blocked.
 * - When only one of the two front corners is blocked the spin is a *mini*,
 *   unless the rotation used the last kick offset (index 4), which promotes it
 *   to a full T-spin.
 */
export function detectTSpin(
  board: Board,
  piece: ActivePiece | null,
  lastActionWasRotation: boolean,
  lastKick: number
): TSpinResult | null {
  if (!piece || piece.type !== 'T' || !lastActionWasRotation) return null;

  const cx = piece.x + 1;
  const cy = piece.y + 1;

  const blocked = (x: number, y: number): boolean => {
    if (x < 0 || x >= COLS || y >= ROWS) return true;
    if (y >= 0 && board[y][x]) return true;
    return false;
  };

  let corners = 0;
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as Array<[number, number]>) {
    if (blocked(cx + dx, cy + dy)) corners++;
  }
  if (corners < 3) return null;

  let frontFilled = 0;
  for (const [dx, dy] of FRONT_CORNERS[piece.rot]) {
    if (blocked(cx + dx, cy + dy)) frontFilled++;
  }

  const full = frontFilled === 2 || lastKick === 4;
  return { mini: !full, corners };
}
