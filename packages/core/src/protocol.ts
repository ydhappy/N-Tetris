import type { AiLevel } from './ai.js';
import type { AvatarId } from './identity.js';
import type { EngineSnapshot, GameMode, ItemCode } from './types.js';

export const PROTOCOL_VERSION = 1;

export type TeamMode = 'solo' | 'team2' | 'team3';
export type RoomStatus = 'waiting' | 'playing' | 'finished';
/** Classic Netmarble lobby channels. */
export type ChannelKind = 'beginner' | 'ranked' | 'free';

export const CHANNEL_LABELS: Record<ChannelKind, string> = {
  beginner: '초보',
  ranked: '등급',
  free: '자유채널'
};

export function isChannelKind(value: unknown): value is ChannelKind {
  return value === 'beginner' || value === 'ranked' || value === 'free';
}

export interface RoomPlayer {
  id: string;
  name: string;
  /** Pixel mini-character beside the nickname. */
  avatarId: AvatarId;
  /** Stable 1-based slot in the room (1..maxPlayers). */
  slot: number;
  team: number;
  ready: boolean;
  isHost: boolean;
  isBot: boolean;
  /** Difficulty of an AI player, null for a human. */
  botLevel: AiLevel | null;
  connected: boolean;
}

export interface RoomInfo {
  id: string;
  name: string;
  mode: GameMode;
  teamMode: TeamMode;
  channel: ChannelKind;
  maxPlayers: number;
  playerCount: number;
  status: RoomStatus;
}

export interface RoomState extends RoomInfo {
  hostId: string;
  players: RoomPlayer[];
}

export interface PlayerSnapshot {
  id: string;
  name: string;
  avatarId: AvatarId;
  /** Stable 1-based room slot, used by the 1..6 item target keys. */
  slot: number;
  team: number;
  target: string | null;
  bot: boolean;
  botLevel: AiLevel | null;
  connected: boolean;
  engine: EngineSnapshot;
}

export type InputAction =
  | { type: 'move'; dir: -1 | 1 }
  | { type: 'rotate'; dir: 1 | -1 }
  | { type: 'softDrop' }
  | { type: 'hardDrop' };

export type ClientMessage =
  | { t: 'hello'; protocol: number; name: string; avatarId?: AvatarId }
  | { t: 'listRooms' }
  | { t: 'createRoom'; name: string; mode: GameMode; teamMode: TeamMode; maxPlayers: number; channel?: ChannelKind }
  | { t: 'joinRoom'; roomId: string; name: string; avatarId?: AvatarId }
  | { t: 'leaveRoom' }
  | { t: 'ready'; ready: boolean }
  | { t: 'start' }
  | { t: 'input'; action: InputAction }
  | { t: 'useItem'; slot: number; targetId: string | null }
  | { t: 'addBot'; slot?: number; level: AiLevel }
  | { t: 'removeBot'; slot: number }
  | { t: 'setBotLevel'; slot: number; level: AiLevel }
  | { t: 'setTarget'; targetId: string | null }
  | { t: 'chat'; text: string }
  | { t: 'ping'; ts: number };

export type EffectEvent =
  | { t: 'clear'; playerId: string; lines: number; label: string; points: number }
  | { t: 'attack'; fromId: string; toId: string; amount: number }
  | { t: 'garbage'; playerId: string; lines: number }
  | { t: 'itemGain'; playerId: string; code: ItemCode }
  | { t: 'item'; fromId: string; toId: string | null; code: ItemCode }
  | { t: 'ko'; playerId: string };

export type ServerMessage =
  | { t: 'welcome'; id: string; rooms: RoomInfo[]; name: string }
  | { t: 'rooms'; rooms: RoomInfo[] }
  | { t: 'room'; room: RoomState | null }
  | { t: 'start'; room: RoomState; seed: number }
  | { t: 'snapshot'; tick: number; players: PlayerSnapshot[] }
  | { t: 'effects'; events: EffectEvent[] }
  | { t: 'chat'; fromId: string; name: string; text: string; ts: number }
  | { t: 'finished'; winnerIds: string[]; ranking: Array<{ id: string; name: string; score: number; lines: number }> }
  | { t: 'error'; message: string }
  | { t: 'pong'; ts: number };

export type AnyMessage = ClientMessage | ServerMessage;
