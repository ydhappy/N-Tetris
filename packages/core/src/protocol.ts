import type { EngineSnapshot, GameMode, ItemCode } from './types.js';

export const PROTOCOL_VERSION = 1;

export type TeamMode = 'solo' | 'team2' | 'team3';
export type RoomStatus = 'waiting' | 'playing' | 'finished';

export interface RoomPlayer {
  id: string;
  name: string;
  team: number;
  ready: boolean;
  isHost: boolean;
  isBot: boolean;
  connected: boolean;
}

export interface RoomInfo {
  id: string;
  name: string;
  mode: GameMode;
  teamMode: TeamMode;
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
  team: number;
  target: string | null;
  bot: boolean;
  connected: boolean;
  engine: EngineSnapshot;
}

export type InputAction =
  | { type: 'move'; dir: -1 | 1 }
  | { type: 'rotate'; dir: 1 | -1 }
  | { type: 'softDrop' }
  | { type: 'hardDrop' }
  | { type: 'hold' };

export type ClientMessage =
  | { t: 'hello'; protocol: number; name: string }
  | { t: 'listRooms' }
  | { t: 'createRoom'; name: string; mode: GameMode; teamMode: TeamMode; maxPlayers: number }
  | { t: 'joinRoom'; roomId: string; name: string }
  | { t: 'leaveRoom' }
  | { t: 'ready'; ready: boolean }
  | { t: 'start' }
  | { t: 'input'; action: InputAction }
  | { t: 'useItem'; slot: number; targetId: string | null }
  | { t: 'discardItem'; slot: number }
  | { t: 'setTarget'; targetId: string | null }
  | { t: 'chat'; text: string }
  | { t: 'ping'; ts: number };

export type EffectEvent =
  | { t: 'clear'; playerId: string; lines: number; label: string; points: number; tspin: boolean }
  | { t: 'attack'; fromId: string; toId: string; amount: number }
  | { t: 'garbage'; playerId: string; lines: number }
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
