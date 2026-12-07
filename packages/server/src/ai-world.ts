import {
  AI_NICKNAMES,
  AI_OPS_LIMITS,
  AI_ROOM_PRESETS,
  aiAvatarForName,
  aiOptionsFor,
  aiPersonaForName,
  aiRankForName,
  aiTierForRank,
  clampAiTier,
  isAiPersona,
  seededAiRecord,
  type AiCharacterState,
  type AiOpsState,
  type AiPersona,
  type AiRecord,
  type AiRoomPreset,
  type AvatarId,
  type OnlineUser,
  type RoomInfo,
  type RoomStatus,
  type UserStatus
} from '@ntetris/core';
import type { CreateRoomOptions, Room } from './room.js';

/**
 * The server-side AI world (ServerAiWorld).
 *
 * The browser has always had its own `AiWorld`; the Node server did not, so an
 * online lobby only ever showed the people who had connected. This class runs
 * the same idea with the authoritative `Room`: AI characters open rooms by
 * themselves, fill them with real matches (the same GameEngine, garbage, items
 * and KO rules as human play), record wins/losses in a per-character career
 * and immediately start the next match.
 *
 * The rooms it creates live in the server's normal room map, so they appear in
 * the lobby list, in the 접속자 list and can be joined by a human — joining an
 * AI room hands it over to that person (`take()`), and the world opens a fresh
 * AI room in its place.
 */

/** AI rooms tick at 30 Hz: plenty for the bots, half the CPU of a human room. */
export const AI_TICK_MS = 1000 / 30;
/** Pause between two AI matches (the room reads 대기 for a moment). */
export const AI_ROOM_RESTART_MS = 2600;
/** AI characters waiting in the lobby out of the box. */
export const AI_WAITING_DEFAULT = 4;

export interface AiWorldSettings {
  autoCreate: boolean;
  targetRooms: number;
  targetWaiting: number;
}

export interface AiWorldDeps {
  /** Creates and registers a room (the server's own `createRoom`). */
  createRoom: (options: CreateRoomOptions) => Room;
  /** Removes a room from the server's registry. */
  removeRoom: (room: Room) => void;
  /** Something a lobby list / 접속자 list cares about changed. */
  onChange: () => void;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

export class ServerAiWorld {
  readonly settings: AiWorldSettings = {
    autoCreate: true,
    targetRooms: AI_ROOM_PRESETS.length,
    targetWaiting: AI_WAITING_DEFAULT
  };

  rooms: Room[] = [];

  private records = new Map<string, AiRecord>();
  private profiles = new Map<string, { tier?: number; persona?: AiPersona }>();
  private serial = 0;
  private started = false;

  constructor(private readonly deps: AiWorldDeps) {}

  /* ------------------------------------------------------------------ *
   * lifecycle
   * ------------------------------------------------------------------ */

  start(): void {
    if (this.started) return;
    this.started = true;
    this.enforceRoomTarget();
  }

  stop(): void {
    this.started = false;
    for (const room of this.rooms.slice()) this.destroy(room.id);
  }

  /* ------------------------------------------------------------------ *
   * AI characters
   * ------------------------------------------------------------------ */

  rankFor(name: string): number {
    return aiRankForName(name);
  }

  tierFor(name: string): number {
    return clampAiTier(this.profiles.get(name)?.tier ?? aiTierForRank(this.rankFor(name)));
  }

  personaFor(name: string): AiPersona {
    const override = this.profiles.get(name)?.persona;
    return isAiPersona(override) ? override : aiPersonaForName(name);
  }

  recordFor(name: string): AiRecord {
    const key = name.trim();
    let record = this.records.get(key);
    if (!record) {
      record = seededAiRecord(key);
      this.records.set(key, record);
    }
    return record;
  }

  private seatedNames(): Set<string> {
    const seated = new Set<string>();
    for (const room of this.rooms) {
      for (const player of room.players.values()) if (player.isBot) seated.add(player.name);
    }
    return seated;
  }

  private lobbyNames(): string[] {
    const seated = this.seatedNames();
    const names: string[] = [];
    for (const name of AI_NICKNAMES) {
      if (names.length >= this.settings.targetWaiting) break;
      if (!seated.has(name)) names.push(name);
    }
    return names;
  }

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

  /** 접속자 rows: seated AI (room/playing) plus the waiting pool (lobby). */
  users(): OnlineUser[] {
    const seen = new Set<string>();
    const users: OnlineUser[] = [];
    for (const room of this.rooms) {
      for (const player of room.players.values()) {
        if (!player.isBot || seen.has(player.name)) continue;
        seen.add(player.name);
        const record = this.recordFor(player.name);
        users.push({
          id: `ai-${player.id}-${room.id}`,
          name: player.name,
          avatarId: player.avatarId,
          rankIndex: player.rankIndex,
          status: (room.status === 'playing' ? 'playing' : 'room') as UserStatus,
          roomId: room.id,
          roomName: room.name,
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

  /** Rooms summary rows for the 운영 관리 panel. */
  roomSummaries() {
    return this.rooms.map((room) => {
      const info: RoomInfo = room.toInfo();
      return {
        id: info.id,
        name: info.name,
        status: info.status as RoomStatus,
        mode: info.mode,
        teamMode: info.teamMode,
        channel: info.channel,
        playerCount: info.playerCount,
        maxPlayers: info.maxPlayers
      };
    });
  }

  /** Everything the AI 운영 관리 panel renders. */
  state(): AiOpsState {
    const characters: AiCharacterState[] = this.users()
      .map((user) => ({
        name: user.name,
        avatarId: user.avatarId as AvatarId,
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
      rooms: this.roomSummaries(),
      characters
    };
  }

  /* ------------------------------------------------------------------ *
   * 운영 관리 actions
   * ------------------------------------------------------------------ */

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
    this.deps.onChange();
    return this.state();
  }

  setCharacter(name: string, patch: { tier?: number; persona?: AiPersona }): AiOpsState {
    const key = (name ?? '').trim();
    if (!AI_NICKNAMES.includes(key as (typeof AI_NICKNAMES)[number])) return this.state();
    const current = this.profiles.get(key) ?? {};
    if (patch.tier !== undefined) current.tier = clampAiTier(patch.tier, this.tierFor(key));
    if (isAiPersona(patch.persona)) current.persona = patch.persona;
    this.profiles.set(key, current);
    for (const room of this.rooms) {
      room.setBotProfile(key, { tier: this.tierFor(key), persona: this.personaFor(key) });
    }
    this.deps.onChange();
    return this.state();
  }

  /**
   * Opens one AI room immediately (manual creation ignores the target). It
   * stays in 대기 until the operator presses 매치 시작.
   */
  createRoom(preset?: AiRoomPreset): Room | null {
    const chosen = preset ?? AI_ROOM_PRESETS[this.rooms.length % AI_ROOM_PRESETS.length];
    return this.spawn(chosen, false);
  }

  /** 운영 관리: dissolves an AI room; the target follows the new count. */
  dissolve(id: string): boolean {
    if (!this.destroy(id)) return false;
    const floor = AI_OPS_LIMITS.targetRooms.min;
    this.settings.targetRooms = Math.max(floor, Math.min(this.settings.targetRooms, this.rooms.length));
    this.deps.onChange();
    return true;
  }

  /** Drops one AI room (target untouched; used by the target trim). */
  private destroy(id: string): boolean {
    const index = this.rooms.findIndex((room) => room.id === id);
    if (index < 0) return false;
    const [room] = this.rooms.splice(index, 1);
    room.aiManaged = false;
    room.autoRestartMs = 0;
    room.onMatchEnd = null;
    room.stop();
    const anyHuman = [...room.players.values()].some((player) => !player.isBot);
    if (!anyHuman) this.deps.removeRoom(room);
    return true;
  }

  startMatch(id: string): boolean {
    const room = this.rooms.find((entry) => entry.id === id);
    if (!room) return false;
    if (room.status === 'playing') return false;
    if (room.players.size < 2) room.addBots(2 - room.players.size);
    const result = room.start();
    this.deps.onChange();
    return result.ok;
  }

  /**
   * A human walked into an AI room: the world gives the room up (its roster
   * stays, the room drops to 대기 so the newcomer joins on equal terms) and
   * opens a replacement AI room when auto-create is on.
   */
  take(id: string): Room | null {
    const index = this.rooms.findIndex((room) => room.id === id);
    if (index < 0) return null;
    const [room] = this.rooms.splice(index, 1);
    room.releaseToHumans();
    this.enforceRoomTarget();
    this.deps.onChange();
    return room;
  }

  /* ------------------------------------------------------------------ *
   * rooms
   * ------------------------------------------------------------------ */

  private spawn(preset: AiRoomPreset, startNow = true): Room | null {
    const room = this.deps.createRoom({
      name: preset.name,
      mode: preset.mode,
      teamMode: preset.teamMode,
      channel: preset.channel,
      maxPlayers: 6,
      fillWithBots: false,
      aiManaged: true,
      tickMs: AI_TICK_MS,
      autoRestartMs: AI_ROOM_RESTART_MS
    });

    // One seat stays open so the player can walk in at any time.
    const seats = Math.max(2, room.maxPlayers - 1);
    const names = this.pickNames(seats, this.seatedNames());
    for (const name of names) {
      room.addAiBot(
        name,
        this.rankFor(name),
        { tier: this.tierFor(name), persona: this.personaFor(name) },
        aiAvatarForName(name)
      );
    }
    room.onMatchEnd = (finished, ranking, winnerIds) => this.finish(finished, ranking, winnerIds);
    room.onWaiting = () => this.deps.onChange();

    this.rooms.push(room);
    this.serial += 1;
    if (startNow && room.status === 'waiting') room.start();
    this.deps.onChange();
    return room;
  }

  private finish(
    room: Room,
    ranking: Array<{ id: string; name: string; score: number }>,
    winnerIds: string[]
  ): void {
    const winners = new Set(winnerIds);
    for (const row of ranking) {
      const player = room.players.get(row.id);
      if (!player?.isBot) continue;
      const record = this.recordFor(row.name);
      if (winners.has(row.id)) record.wins += 1;
      else record.losses += 1;
    }
    this.deps.onChange();
  }

  private enforceRoomTarget(): void {
    if (!this.settings.autoCreate) return;
    while (this.rooms.length < this.settings.targetRooms) {
      if (!this.spawn(AI_ROOM_PRESETS[this.rooms.length % AI_ROOM_PRESETS.length])) break;
    }
    while (this.rooms.length > this.settings.targetRooms) {
      const last = this.rooms[this.rooms.length - 1];
      if (!last) break;
      this.destroy(last.id);
    }
  }

  /** Options a character's controller would receive (tests/diagnostics). */
  optionsFor(name: string) {
    return aiOptionsFor(this.tierFor(name), this.personaFor(name));
  }

  /** Seated characters grouped by room id. */
  charactersIn(roomId: string): AiCharacterState[] {
    return this.state().characters.filter((character) => character.roomId === roomId);
  }
}
