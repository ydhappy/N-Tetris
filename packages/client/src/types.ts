import type { ActivePiece, ItemCode, ItemDef, PieceType } from '@ntetris/core';
import { ITEMS } from '@ntetris/core';

/** A board as the renderer/HUD needs it, decoupled from net vs local play. */
export interface PlayerView {
  id: string;
  name: string;
  slot: number;
  team: number;
  board: string[];
  boardItems: Array<[number, ItemCode]>;
  active: ActivePiece | null;
  ghost: number;
  pending: number;
  alive: boolean;
  practice: boolean;
  bot: boolean;
  score: number;
  lines: number;
  level: number;
  combo: number;
  b2b: boolean;
  hold: PieceType | null;
  queue: PieceType[];
  slots: ItemCode[];
  connected: boolean;
}

export function itemDef(code: ItemCode): ItemDef {
  return ITEMS[code];
}

export function teamLabel(team: number): string {
  if (team < 0) return '개인전';
  return team === 0 ? '블루팀' : '레드팀';
}
