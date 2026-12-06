import type { ActivePiece, AvatarId, ItemCode, ItemDef, PieceType } from '@ntetris/core';
import { ITEMS } from '@ntetris/core';

/** A board as the renderer/HUD needs it, decoupled from net vs local play. */
export interface PlayerView {
  id: string;
  name: string;
  /** Pixel mini-character drawn beside the nickname. */
  avatarId: AvatarId;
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
  /** AI tier 1..7 (bots only), derived from the bot's company rank. */
  botTier?: number | null;
  score: number;
  lines: number;
  level: number;
  combo: number;
  queue: PieceType[];
  slots: ItemCode[];
  connected: boolean;
  /** Rank badge shown next to the player (real rank for you, seeded for AI). */
  rank?: string;
  /** 0-based rank index for the SVG badge. */
  rankIndex?: number | null;
  /** RP shown in the HUD for the local player. */
  rp?: number | null;
}

export function itemDef(code: ItemCode): ItemDef {
  return ITEMS[code];
}

export function teamLabel(team: number): string {
  if (team < 0) return '개인전';
  return team === 0 ? '블루팀' : '레드팀';
}
