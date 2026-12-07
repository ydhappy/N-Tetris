import {
  AI_PERSONAS,
  aiOptionsFor,
  aiPersonaForName,
  aiPersonaProfile,
  aiRankForName,
  aiTierForRank,
  clampAiTier,
  isAiPersona,
  type AiPersona
} from './ai.js';
import { LocalRoomEngine, type LocalMatchResult } from './local-room.js';
import { AI_NICKNAMES, aiIdentityAt, type AvatarId } from './identity.js';
import type {
  AiCharacterState,
  AiOpsState,
  ChannelKind,
  OnlineUser,
  RoomState,
  TeamMode
} from './protocol.js';
import { AI_OPS_LIMITS } from './protocol.js';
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
 *
 * Since v6 the world is also a small 운영 관리 console: `state()` describes the
 * AI rooms and characters, and `setSettings` / `setCharacter` / `createRoom` /
 * `dissolve` / `startMatch` are what the AI 운영 관리 panel drives. The Node
 * server implements the same surface in `ServerAiWorld`.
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
/** Minimum gap between two automatic AI rooms. */
export const AI_ROOM_SPAWN_MS = 1200;
/** AI characters waiting in the lobby out of the box. */
export const AI_WAITING_DEFAULT = 4;

export interface AiWorldSettings {
  autoCreate: boolean;
  targetRooms: number;
  targetWaiting: number;
}

export interface AiRoomEntry {
  id: string;
  name: string;
  mode: GameMode;
  teamMode: TeamMode;
  channel: ChannelKind;
  room: LocalRoomEngine;
  /** False for a manually created room waiting for its 매치 시작 press. */
  autoStart: boolean;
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

/** Mini-character of an AI nickname (the same one everywhere). */
export function aiAvatarForName(name: string): AvatarId {
  const index = Math.max(0, AI_NICKNAMES.indexOf(name as (typeof AI_NICKNAMES)[number]));
  return aiIdentityAt(index).avatarId;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

export class AiWorld {
  readonly rooms: AiRoomEntry[] = [];
  settings: AiWorldSettings = {
    autoCreate: true,
    targetRooms: AI_ROOM_PRESETS.length,
    targetWaiting: AI_WAITING_DEFAULT
  };

  private records = new Map<string, AiRecord>();
  private profiles = new Map<string, { tier?: number; persona?: AiPersona }>();
  private timers: number[] = [];
  private serial = 0;
  private seedState: number;
  private spawnCooldown = 0;

  /** `seed` makes the whole lobby reproducible (tests, replays). */
  constructor(roomCount = AI_ROOM_PRESETS.length, seed = Math.floor(Math.random() * 0xffffff)) {
    this.seedState = (seed || 1) >>> 0;
    const target = clampInt(roomCount, 0, AI_OPS_LIMITS.targetRooms.max, AI_ROOM_PRESETS.length);
    this.settings.targetRooms = target;
    for (let i = 0; i < target; i++) this.spawn(AI_ROOM_PRESETS[i % AI_ROOM_PRESETS.length]);
  }

  private nextSeed(): number {
    this.seedState = (Math.imul(this.seedState, 1664525) + 1013904223) >>> 0;
    return this.seedState % 0xffffff;
  }

  /* ------------------------------------------------------------------ *
   * AI characters
   * ------------------------------------------------------------------ */

  /** Company rank (0..12) of an AI character. */
  rankFor(name: string): number {
    return aiRankForName(name);
  }

  /** AI difficulty 1..7 of a character (override, else derived from its rank). */
  tierFor(name: string): number {
    const override = this.profiles.get(name)?.tier;
    return clampAiTier(override ?? aiTierForRank(this.rankFor(name)));
  }

  /** Play style of a character (override, else its stable default). */
  personaFor(name: string): AiPersona {
    const override = this.profiles.get(name)?.persona;
    return isAiPersona(override) ? override : aiPersonaForName(name);
  }

  private seatedNames(): Set<string> {
    const seated = new Set<string>();
    for (const entry of this.rooms) {
      for (const player of entry.room.players) if (player.bot) seated.add(player.name);
    }
    return seated;
  }

  /** AI characters waiting in the lobby (not seated in any room). */
  private lobbyNames(): string[] {
    const seated = this.seatedNames();
    const names: string[] = [];
    for (const name of AI_NICKNAMES) {
      if (names.length >= this.settings.targetWaiting) break;
      if (!seated.has(name)) names.push(name);
    }
    return names;
  }

  /** Picks `count` unused AI names, rotating with the spawn serial. */
  private pickNames(count: number, exclude: Set<string>): string[] {
    const names: string[] = [];
    const size = AI_NICKNAMES.length;
    const start = (this.serial * 3) % size;
    for (let step = 0; step < size && names.length < count; step++) {
      const name = AI_NICKNAMES[(start + step) % size] as string;
      if (exclude.has(name)) continue;
      names.push(name);
    }
    return names;
  }

  /** A resident AI player config for a room seat. */
  private seatConfig(name: string): {
    name: string;
    avatarId: AvatarId;
    bot: true;
    rankIndex: number;
    aiTier: number;
    persona: AiPersona;
  } {
    return {
      name,
      avatarId: aiAvatarForName(name),
      bot: true,
      rankIndex: this.rankFor(name),
      aiTier: this.tierFor(name),
      persona: this.personaFor(name)
    };
  }

  /* ------------------------------------------------------------------ *
   * rooms
   * ------------------------------------------------------------------ */

  /** Adds a room back at the preset's slot so the lobby never runs dry. */
  private spawn(preset: AiRoomPreset, autoStart = true): AiRoomEntry {
    // One seat stays open so the player can walk in at any time; the room
    // still runs a full AI match with the bots that are seated.
    const seats = Math.max(2, seatsFor(preset.teamMode) - 1);
    const names = this.pickNames(seats, this.seatedNames());
    const room = new LocalRoomEngine({
      mode: preset.mode,
      teamMode: preset.teamMode,
      players: names.map((name) => this.seatConfig(name)),
      channel: preset.channel,
      seed: this.nextSeed()
    });
    if (autoStart) room.start();
    this.serial += 1;
    const entry: AiRoomEntry = {
      id: `ai-room-${this.serial}-${room.seed}`,
      name: preset.name,
      mode: preset.mode,
      teamMode: preset.teamMode,
      channel: preset.channel,
      room,
      autoStart
    };
    this.rooms.push(entry);
    this.timers.push(0);
    return entry;
  }

  /** Lobby rows for the AI rooms (live score header comes from the room). */
  roomStates(): RoomState[] {
    return this.rooms.map((entry) => {
      const state = entry.room.roomState(entry.name);
      return { ...state, id: entry.id, name: entry.name, aiRoom: true } as RoomState;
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

  /** Every AI currently seated in an AI room or waiting in the lobby. */
  users(): OnlineUser[] {
    const seen = new Set<string>();
    const users: OnlineUser[] = [];
    for (const entry of this.rooms) {
      for (const player of entry.room.players) {
        if (!player.bot) continue;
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
          losses: record.losses,
          tier: player.aiTier,
          persona: player.persona
        });
      }
    }
    for (const name of this.lobbyNames()) {
      if (seen.has(name)) continue;
      seen.add(name);
      const record = this.recordFor(name);
      users.push({
        id: `ai-lobby-${name}`,
        name,
        avatarId: aiAvatarForName(name),
        rankIndex: this.rankFor(name),
        status: 'lobby',
        roomId: null,
        roomName: null,
        bot: true,
        wins: record.wins,
        losses: record.losses,
        tier: this.tierFor(name),
        persona: this.personaFor(name)
      });
    }
    return users.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }

  /** Hands a room to the player: it leaves the AI world for good. */
  take(id: string): AiRoomEntry | null {
    const index = this.rooms.findIndex((entry) => entry.id === id);
    if (index < 0) return null;
    const [entry] = this.rooms.splice(index, 1);
    this.timers.splice(index, 1);
    if (this.settings.autoCreate) {
      this.spawn(AI_ROOM_PRESETS[this.rooms.length % AI_ROOM_PRESETS.length]);
    }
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

  /* ------------------------------------------------------------------ *
   * AI 운영 관리 console
   * ------------------------------------------------------------------ */

  /** Everything the 운영 관리 panel renders. */
  state(): AiOpsState {
    const characters: AiCharacterState[] = this.users()
      .map((user) => ({
        name: user.name,
        avatarId: user.avatarId,
        rankIndex: user.rankIndex,
        tier: this.tierFor(user.name),
        persona: this.personaFor(user.name),
        wins: user.wins ?? 0,
        losses: user.losses ?? 0,
        status: user.status,
        roomId: user.roomId,
        roomName: user.roomName
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));

    return {
      autoCreate: this.settings.autoCreate,
      targetRooms: this.settings.targetRooms,
      targetWaiting: this.settings.targetWaiting,
      activeRooms: this.rooms.length,
      waitingAi: this.lobbyNames().length,
      rosterSize: AI_NICKNAMES.length,
      rooms: this.rooms.map((entry) => ({
        id: entry.id,
        name: entry.name,
        status: entry.room.status,
        mode: entry.mode,
        teamMode: entry.teamMode,
        channel: entry.channel,
        playerCount: entry.room.players.length,
        maxPlayers: entry.room.maxPlayers
      })),
      characters
    };
  }

  /** Auto-create switch and the two population targets. */
  setSettings(patch: { autoCreate?: boolean; targetRooms?: number; targetWaiting?: number }): AiOpsState {
    if (typeof patch.autoCreate === 'boolean') this.settings.autoCreate = patch.autoCreate;
    if (patch.targetRooms !== undefined) {
      const { min, max } = AI_OPS_LIMITS.targetRooms;
      this.settings.targetRooms = clampInt(patch.targetRooms, min, max, this.settings.targetRooms);
    }
    if (patch.targetWaiting !== undefined) {
      const { min, max } = AI_OPS_LIMITS.targetWaiting;
      this.settings.targetWaiting = clampInt(patch.targetWaiting, min, max, this.settings.targetWaiting);
    }
    this.enforceRoomTarget();
    return this.state();
  }

  /** Keeps the number of AI rooms at the target (only when auto-create is on). */
  private enforceRoomTarget(): void {
    if (!this.settings.autoCreate) return;
    while (this.rooms.length < this.settings.targetRooms) {
      this.spawn(AI_ROOM_PRESETS[this.rooms.length % AI_ROOM_PRESETS.length]);
    }
    while (this.rooms.length > this.settings.targetRooms) {
      const last = this.rooms[this.rooms.length - 1];
      if (!last) break;
      this.remove(last.id);
    }
  }

  /** Drops one AI room from the world (target untouched). */
  private remove(id: string): boolean {
    const index = this.rooms.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    this.rooms.splice(index, 1);
    this.timers.splice(index, 1);
    return true;
  }

  /** Difficulty / persona of one AI character (applies to seated bots at once). */
  setCharacter(name: string, patch: { tier?: number; persona?: AiPersona }): AiOpsState {
    const key = (name ?? '').trim();
    if (!AI_NICKNAMES.includes(key as (typeof AI_NICKNAMES)[number])) return this.state();
    const current = this.profiles.get(key) ?? {};
    if (patch.tier !== undefined) current.tier = clampAiTier(patch.tier, this.tierFor(key));
    if (isAiPersona(patch.persona)) current.persona = patch.persona;
    this.profiles.set(key, current);

    for (const entry of this.rooms) {
      for (const player of entry.room.players) {
        if (!player.bot || player.name !== key) continue;
        entry.room.setBotProfile(player.slot, {
          tier: this.tierFor(key),
          persona: this.personaFor(key)
        });
      }
    }
    return this.state();
  }

  /**
   * Opens one AI room right away (manual, works even with auto-create off).
   * It waits in 대기 until the operator presses 매치 시작, so 방 생성 → 매치
   * 시작 is a visible two-step action in the panel.
   */
  createRoom(preset?: AiRoomPreset): AiRoomEntry {
    const chosen = preset ?? AI_ROOM_PRESETS[this.rooms.length % AI_ROOM_PRESETS.length];
    return this.spawn(chosen, false);
  }

  /**
   * 운영 관리: dissolves an AI room (its bots go back to the lobby pool). The
   * target follows the new count so the world does not immediately reopen it.
   */
  dissolve(id: string): boolean {
    if (!this.remove(id)) return false;
    const floor = AI_OPS_LIMITS.targetRooms.min;
    this.settings.targetRooms = Math.max(floor, Math.min(this.settings.targetRooms, this.rooms.length));
    return true;
  }

  /** Starts the next match of an AI room immediately (fills empty seats first). */
  startMatch(id: string): boolean {
    const entry = this.find(id);
    if (!entry) return false;
    const room = entry.room;
    if (room.status === 'playing') return false;
    if (room.players.length < 2) room.fillEmptyWithBots();
    entry.autoStart = true;
    room.start();
    return true;
  }

  /** Drives every AI room. A room a human sits in is left to the client. */
  update(dt: number): void {
    this.spawnCooldown = Math.max(0, this.spawnCooldown - dt);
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
      if (!entry.autoStart) return;
      this.timers[index] = (this.timers[index] ?? 0) - dt;
      if (this.timers[index] <= 0) {
        room.start();
        this.timers[index] = 0;
      }
    });

    // Keep the crowd at the target even after a room was handed to a player.
    if (this.settings.autoCreate && this.rooms.length < this.settings.targetRooms && this.spawnCooldown <= 0) {
      this.spawn(AI_ROOM_PRESETS[this.rooms.length % AI_ROOM_PRESETS.length]);
      this.spawnCooldown = AI_ROOM_SPAWN_MS;
    }
  }

  /** Everything the AI 운영 관리 panel may show about one character. */
  characterFor(name: string): AiCharacterState | null {
    return this.state().characters.find((character) => character.name === name) ?? null;
  }

  /** Persona profile of a character (icon/label/blurb for the panel). */
  profileFor(name: string) {
    return aiPersonaProfile(this.personaFor(name));
  }

  /** Options a controller uses for a character (tests and diagnostics). */
  optionsFor(name: string) {
    return aiOptionsFor(this.tierFor(name), this.personaFor(name));
  }

  /** All four personas, for UI lists. */
  get personas(): readonly AiPersona[] {
    return AI_PERSONAS;
  }
}
