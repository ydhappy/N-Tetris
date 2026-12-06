import { AI_NICKNAMES, aiIdentityAt } from './identity.js';
import { LocalRoomEngine, type LocalMatchResult } from './local-room.js';
import type { ChannelKind, OnlineUser, RoomState, TeamMode } from './protocol.js';
import type { GameMode } from './types.js';

/**
 * The living lobby: a few rooms that AI players run by themselves.
 *
 * The static build has no server, so without this the lobby feels empty and
 * the 접속자 list only ever shows the player. These rooms start a real match
 * between bots, play it to the end, record the result in each AI's career, and
 * immediately start the next one — exactly what the player sees when they walk
 * into an arcade.
 *
 * A room is handed over to the player the moment they join it (`take()`); the
 * world then spawns a fresh AI room so the lobby keeps its population.
 */

export interface AiRecord {
  wins: number;
  losses: number;
}

export interface AiRoomPreset {
  name: string;
  mode: GameMode;
  teamMode: TeamMode;
  channel: ChannelKind;
}

export const AI_ROOM_PRESETS: readonly AiRoomPreset[] = [
  { name: 'AI 초보 아이템전', mode: 'item', teamMode: 'solo', channel: 'beginner' },
  { name: 'AI 등급 노템전', mode: 'normal', teamMode: 'solo', channel: 'ranked' },
  { name: 'AI 자유 아이템전', mode: 'item', teamMode: 'solo', channel: 'free' }
];

/** Pause between two AI matches so the room reads 대기 for a moment. */
export const AI_ROOM_RESTART_MS = 2600;

export interface AiRoomEntry {
  id: string;
  name: string;
  mode: GameMode;
  teamMode: TeamMode;
  channel: ChannelKind;
  room: LocalRoomEngine;
}

function seatsFor(teamMode: TeamMode): number {
  return teamMode === 'team2' ? 4 : teamMode === 'team3' ? 6 : 6;
}

/** Stable hash so an AI's career never flickers between reloads. */
function nameHash(name: string): number {
  let hash = 2166136261;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/** Seeded career record for a bot (wins always ≥ losses for the veterans). */
export function seededAiRecord(name: string): AiRecord {
  const hash = nameHash(name);
  const index = Math.max(0, AI_NICKNAMES.indexOf(name as (typeof AI_NICKNAMES)[number]));
  const wins = 9 + (hash % 120) + index * 3;
  const losses = 7 + ((hash >>> 9) % 90) + Math.floor(index / 2) * 2;
  return { wins, losses };
}

export class AiWorld {
  readonly rooms: AiRoomEntry[] = [];
  private records = new Map<string, AiRecord>();
  private timers: number[] = [];
  private serial = 0;
  private seedState: number;

  /** `seed` makes the whole lobby reproducible (tests, replays). */
  constructor(roomCount = AI_ROOM_PRESETS.length, seed = Math.floor(Math.random() * 0xffffff)) {
    this.seedState = (seed || 1) >>> 0;
    for (let i = 0; i < roomCount; i++) this.spawn(AI_ROOM_PRESETS[i % AI_ROOM_PRESETS.length]);
  }

  private nextSeed(): number {
    this.seedState = (Math.imul(this.seedState, 1664525) + 1013904223) >>> 0;
    return this.seedState % 0xffffff;
  }

  /** Adds the entry back at the preset's slot so the lobby never runs dry. */
  private spawn(preset: AiRoomPreset): AiRoomEntry {
    // One seat stays open so the player can walk in at any time; the room
    // still runs a full AI match with the bots that are seated.
    const seats = Math.max(2, seatsFor(preset.teamMode) - 1);
    const players = Array.from({ length: seats }, (_, index) => {
      const identity = aiIdentityAt(index + this.serial * 5);
      return { name: identity.name, avatarId: identity.avatarId, bot: true };
    });
    const room = new LocalRoomEngine({
      mode: preset.mode,
      teamMode: preset.teamMode,
      players,
      channel: preset.channel,
      seed: this.nextSeed()
    });
    room.start();
    this.serial += 1;
    const entry: AiRoomEntry = {
      id: `ai-room-${this.serial}-${room.seed}`,
      name: preset.name,
      mode: preset.mode,
      teamMode: preset.teamMode,
      channel: preset.channel,
      room
    };
    this.rooms.push(entry);
    this.timers.push(0);
    return entry;
  }

  /** Lobby rows for the AI rooms (live score header comes from the room). */
  roomStates(): RoomState[] {
    return this.rooms.map((entry) => {
      const state = entry.room.roomState(entry.name);
      return { ...state, id: entry.id, name: entry.name };
    });
  }

  find(id: string): AiRoomEntry | null {
    return this.rooms.find((entry) => entry.id === id) ?? null;
  }

  /** Career of one AI (seeded on first sight, then live-updated). */
  recordFor(name: string): AiRecord {
    const key = name.trim();
    let record = this.records.get(key);
    if (!record) {
      record = seededAiRecord(key);
      this.records.set(key, record);
    }
    return record;
  }

  allRecords(): Array<{ name: string } & AiRecord> {
    return [...this.records.entries()].map(([name, record]) => ({ name, ...record }));
  }

  /** Every AI currently seated in an AI room, as 접속자 rows. */
  users(): OnlineUser[] {
    const seen = new Set<string>();
    const users: OnlineUser[] = [];
    for (const entry of this.rooms) {
      for (const player of entry.room.players) {
        if (seen.has(player.name)) continue;
        seen.add(player.name);
        const record = this.recordFor(player.name);
        users.push({
          id: `ai-${player.id}-${entry.id}`,
          name: player.name,
          avatarId: player.avatarId,
          rankIndex: player.rankIndex,
          status: entry.room.status === 'playing' ? 'playing' : 'room',
          roomId: entry.id,
          roomName: entry.name,
          bot: true,
          wins: record.wins,
          losses: record.losses
        });
      }
    }
    return users.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }

  /** Hands a room to the player: it leaves the AI world for good. */
  take(id: string): AiRoomEntry | null {
    const index = this.rooms.findIndex((entry) => entry.id === id);
    if (index < 0) return null;
    const [entry] = this.rooms.splice(index, 1);
    this.timers.splice(index, 1);
    this.spawn(AI_ROOM_PRESETS[index % AI_ROOM_PRESETS.length]);
    return entry;
  }

  private finish(entry: AiRoomEntry, result: LocalMatchResult): void {
    const winners = new Set(result.winnerSlots);
    for (const row of result.ranking) {
      const record = this.recordFor(row.name);
      if (winners.has(row.slot)) record.wins += 1;
      else record.losses += 1;
    }
    void entry;
  }

  /** Drives every AI room. A room a human sits in is left to the client. */
  update(dt: number): void {
    this.rooms.forEach((entry, index) => {
      const room = entry.room;
      if (room.players.some((player) => !player.bot)) return;
      if (room.status === 'playing') {
        room.update(dt);
        room.drainEffects();
        const result = room.takeResult();
        if (result) {
          this.finish(entry, result);
          room.returnToWaiting();
          this.timers[index] = AI_ROOM_RESTART_MS;
        }
        return;
      }
      this.timers[index] = (this.timers[index] ?? 0) - dt;
      if (this.timers[index] <= 0) {
        room.start();
        this.timers[index] = 0;
      }
    });
  }
}
