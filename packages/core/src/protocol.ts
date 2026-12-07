import type { AiPersona } from './ai.js';
import type { AvatarId } from './identity.js';
import type { EngineSnapshot, GameMode, ItemCode } from './types.js';

export const PROTOCOL_VERSION = 1;

export type TeamMode = 'solo' | 'team2' | 'team3';
export type RoomStatus = 'waiting' | 'playing' | 'finished';
/** Classic Netmarble lobby channels. */
export type ChannelKind = 'beginner' | 'ranked' | 'free';
/** Where a connected person is right now. */
export type UserStatus = 'lobby' | 'room' | 'playing';

export const CHANNEL_LABELS: Record<ChannelKind, string> = {
  beginner: '초보',
  ranked: '등급',
  free: '자유채널'
};

export const USER_STATUS_LABELS: Record<UserStatus, string> = {
  lobby: '대기중',
  room: '방 안',
  playing: '게임중'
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
  /**
   * Company rank index (0 = 수습사원 .. 12 = 회장). For a bot this rank also
   * decides its AI tier, so the room no longer needs a difficulty selector.
   */
  rankIndex: number;
  /** AI company rank for a bot, null for a human (mirror of rankIndex). */
  botRank: number | null;
  /** AI difficulty 1..7 of a bot (null for a human). Defaults from its rank. */
  aiTier?: number | null;
  /** AI play style of a bot (null for a human). */
  persona?: AiPersona | null;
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
  /** True for a lobby room the AI world runs by itself (always joinable). */
  aiRoom?: boolean;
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
  rankIndex: number;
  connected: boolean;
  engine: EngineSnapshot;
}

/** A person connected to the lobby (Whisper / invite target). */
export interface OnlineUser {
  id: string;
  name: string;
  avatarId: AvatarId;
  rankIndex: number;
  status: UserStatus;
  roomId: string | null;
  roomName: string | null;
  /** True for an autonomous AI player (lobby AI rooms). */
  bot?: boolean;
  /** Career record shown by the long-press profile popup. */
  wins?: number;
  losses?: number;
  /** AI difficulty (1..7) and play style of an AI row. */
  tier?: number;
  persona?: AiPersona;
}

export type InputAction =
  | { type: 'move'; dir: -1 | 1 }
  | { type: 'rotate'; dir: 1 | -1 }
  | { type: 'softDrop' }
  | { type: 'hardDrop' };

/* ------------------------------------------------------------------ *
 * AI 운영 관리 (AI operations console)
 * ------------------------------------------------------------------ */

/** One AI character as the 운영 관리 panel sees it. */
export interface AiCharacterState {
  name: string;
  avatarId: AvatarId;
  rankIndex: number;
  /** Difficulty 1..7. */
  tier: number;
  persona: AiPersona;
  wins: number;
  losses: number;
  status: UserStatus;
  roomId: string | null;
  roomName: string | null;
}

/** One AI-owned room as the 운영 관리 panel sees it. */
export interface AiRoomSummary {
  id: string;
  name: string;
  status: RoomStatus;
  mode: GameMode;
  teamMode: TeamMode;
  channel: ChannelKind;
  playerCount: number;
  maxPlayers: number;
}

/** Full snapshot the AI 운영 관리 panel renders. */
export interface AiOpsState {
  /** True when the world opens replacement rooms on its own. */
  autoCreate: boolean;
  /** How many AI rooms the world keeps alive. */
  targetRooms: number;
  /** How many AI characters wait in the lobby (접속자 대기중). */
  targetWaiting: number;
  activeRooms: number;
  waitingAi: number;
  rosterSize: number;
  rooms: AiRoomSummary[];
  characters: AiCharacterState[];
}

export type AiOpsAction =
  | { op: 'state' }
  | { op: 'settings'; autoCreate?: boolean; targetRooms?: number; targetWaiting?: number }
  | { op: 'set'; name: string; tier?: number; persona?: AiPersona }
  | { op: 'createRoom' }
  | { op: 'dissolveRoom'; roomId: string }
  | { op: 'startMatch'; roomId: string };

export const AI_OPS_LIMITS = {
  /** Minimum/maximum simultaneous AI rooms. */
  targetRooms: { min: 1, max: 6 },
  /** Minimum/maximum AI characters waiting in the lobby. */
  targetWaiting: { min: 0, max: 20 }
} as const;

export type ClientMessage =
  | { t: 'hello'; protocol: number; name: string; avatarId?: AvatarId; rankIndex?: number }
  | { t: 'listRooms' }
  | { t: 'createRoom'; name: string; mode: GameMode; teamMode: TeamMode; maxPlayers: number; channel?: ChannelKind }
  | { t: 'joinRoom'; roomId: string; name: string; avatarId?: AvatarId; rankIndex?: number }
  | { t: 'leaveRoom' }
  | { t: 'ready'; ready: boolean }
  | { t: 'start' }
  | { t: 'input'; action: InputAction }
  | { t: 'useItem'; slot: number; targetId: string | null }
  | { t: 'addBot'; slot?: number; rankIndex?: number }
  | { t: 'removeBot'; slot: number }
  /** AI 운영 관리: read/change the lobby AI world (server mode). */
  | { t: 'aiOps'; action: AiOpsAction }
  | { t: 'setTarget'; targetId: string | null }
  | { t: 'chat'; text: string }
  | { t: 'lobbyChat'; text: string }
  | { t: 'whisper'; toId: string; text: string }
  | { t: 'invite'; toId: string; roomId: string }
  | { t: 'ping'; ts: number };

export type EffectEvent =
  | { t: 'clear'; playerId: string; lines: number; label: string; points: number; bonus?: number; streak?: number }
  | { t: 'attack'; fromId: string; toId: string; amount: number }
  | { t: 'garbage'; playerId: string; lines: number }
  | { t: 'itemGain'; playerId: string; code: ItemCode }
  | { t: 'item'; fromId: string; toId: string | null; code: ItemCode }
  | { t: 'ko'; playerId: string };

export type ServerMessage =
  | { t: 'welcome'; id: string; rooms: RoomInfo[]; name: string; users: OnlineUser[] }
  | { t: 'rooms'; rooms: RoomInfo[] }
  | { t: 'users'; users: OnlineUser[] }
  | { t: 'room'; room: RoomState | null }
  | { t: 'start'; room: RoomState; seed: number }
  | { t: 'snapshot'; tick: number; players: PlayerSnapshot[] }
  | { t: 'effects'; events: EffectEvent[] }
  | { t: 'chat'; fromId: string; name: string; text: string; ts: number }
  | { t: 'lobbyChat'; fromId: string; name: string; text: string; ts: number }
  | { t: 'whisper'; fromId: string; fromName: string; toId: string; toName: string; text: string; ts: number }
  | { t: 'invite'; fromId: string; fromName: string; roomId: string; roomName: string; ts: number }
  | { t: 'finished'; winnerIds: string[]; ranking: MatchRankingRow[] }
  | { t: 'aiState'; state: AiOpsState }
  | { t: 'error'; message: string }
  | { t: 'pong'; ts: number };

/** One line of the post-match result table. */
export interface MatchRankingRow {
  id: string;
  name: string;
  score: number;
  /** Lines cleared (used for RP, no longer shown in the result table). */
  lines: number;
  /** Highest combo of the match — what the result table shows instead. */
  maxCombo?: number;
}

export type AnyMessage = ClientMessage | ServerMessage;
