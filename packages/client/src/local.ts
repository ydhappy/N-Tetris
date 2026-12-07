import {
  AiWorld,
  LocalRoomEngine,
  RANKS,
  DEFAULT_AVATAR_ID,
  isAvatarId,
  pickAiIdentity,
  rankProgress,
  type AiOpsState,
  type AiPersona,
  type AiRecord,
  type AvatarId,
  type ChannelKind,
  type EffectEvent,
  type EngineSnapshot,
  type InputAction,
  type LocalMatchResult,
  type OnlineUser,
  type RoomActionResult,
  type RoomState,
  type TeamMode
} from '@ntetris/core';
import type { GameMode } from '@ntetris/core';
import { profileStore } from './profile';
import type { PlayerView } from './types';

/**
 * Browser-side glue around the core `LocalRoomEngine`: maps engine snapshots
 * to the renderer's `PlayerView`, forwards effects, and reports the result
 * once so the rank system is never applied twice.
 */
export class LocalMatch {
  readonly room: LocalRoomEngine;
  name: string;
  onEffect: (effect: EffectEvent) => void = () => {};
  onFinished: (result: LocalMatchResult) => void = () => {};

  private notified = false;

  constructor(options: {
    name: string;
    mode: GameMode;
    teamMode: TeamMode;
    players: Array<{ name: string; avatarId?: AvatarId; bot?: boolean; rankIndex?: number }>;
    seed?: number;
    channel?: ChannelKind;
  }) {
    this.name = options.name;
    this.room = new LocalRoomEngine({
      mode: options.mode,
      teamMode: options.teamMode,
      players: options.players,
      seed: options.seed,
      channel: options.channel
    });
  }

  get id(): string {
    return `local-${this.name}-${this.room.seed}`;
  }

  get selfId(): string {
    return this.room.selfId;
  }

  get mode(): GameMode {
    return this.room.mode;
  }

  get teamMode(): TeamMode {
    return this.room.teamMode;
  }

  get channel(): ChannelKind {
    return this.room.channel;
  }

  canStart(): RoomActionResult {
    return this.room.canStart();
  }

  get status(): 'waiting' | 'playing' | 'finished' {
    return this.room.status;
  }

  get finished(): boolean {
    return this.room.status === 'finished';
  }

  get inPractice(): boolean {
    return this.room.inPractice;
  }

  get selfAlive(): boolean {
    return this.room.selfAlive;
  }

  renameSelf(name: string): void {
    this.room.setSelfName(name);
  }

  setAvatar(avatarId: AvatarId): void {
    this.room.setSelfAvatar(avatarId);
  }

  /** Back to the room after a match — the roster and room stay alive. */
  backToRoom(): void {
    this.room.returnToWaiting();
    this.notified = false;
  }

  start(seed?: number): void {
    this.notified = false;
    this.room.start(seed);
  }

  update(dt: number): void {
    if (this.status === 'waiting') return;
    this.room.update(dt);
    for (const effect of this.room.drainEffects()) this.onEffect(effect);
    const result = this.room.takeResult();
    if (result && !this.notified) {
      this.notified = true;
      this.onFinished(result);
    }
  }

  input(action: InputAction): void {
    this.room.input(action);
  }

  useItemOnSlot(slot: number): { ok: boolean; reason?: string } {
    return this.room.useItem(slot);
  }

  /** Fires the oldest item on my own board (self-only items). */
  useItemSelf(): { ok: boolean; reason?: string } {
    return this.room.useItemSelf();
  }

  /* Host AI management (the room engine enforces host-only permission). */
  addBot(slot: number | undefined): RoomActionResult {
    return this.room.addBot(slot, this.room.hostId);
  }

  removeBot(slot: number): RoomActionResult {
    return this.room.removeBot(slot, this.room.hostId);
  }

  /** Seats a second human (a guest tab joining over BroadcastChannel). */
  addHuman(name: string, avatarId?: AvatarId, rankIndex = 0) {
    return this.room.addHuman(name, avatarId, rankIndex);
  }

  removeHuman(playerId: string): RoomActionResult {
    return this.room.removeHuman(playerId);
  }

  inputFrom(playerId: string, action: InputAction): void {
    this.room.inputFrom(playerId, action);
  }

  useItemAs(playerId: string, slot: number): RoomActionResult {
    return this.room.useItemAs(playerId, slot);
  }

  /** Fills the empty slots before 게임시작, like the classic lobby. */
  fillWithAi(): number {
    return this.room.fillEmptyWithBots();
  }

  beginPractice(): boolean {
    return this.room.beginPractice();
  }

  roomState(): RoomState {
    return { ...this.room.roomState(this.name), id: this.id };
  }

  /** Rank label shown next to a player: real profile rank for you, a seeded
   * ladder rank for bots so the room and result screens feel like Netmarble. */
  rankFor(id: string): string {
    const index = this.rankIndexFor(id);
    return RANKS[index ?? 0] ?? RANKS[0];
  }

  /** 0-based rank index (used for the SVG badge). */
  rankIndexFor(id: string): number | null {
    if (id === this.selfId) return rankProgress(profileStore.value.rank.rp).index;
    const player = this.room.players.find((p) => p.id === id);
    if (player) return player.rankIndex;
    return null;
  }

  rpFor(id: string): number | null {
    return id === this.selfId ? profileStore.value.rank.rp : null;
  }

  views(): PlayerView[] {
    return this.room.views().map((view) => ({
      id: view.id,
      name: view.name,
      avatarId: view.avatarId,
      slot: view.slot,
      team: view.team,
      board: view.engine.board,
      boardItems: view.engine.boardItems,
      active: view.engine.active,
      ghost: view.engine.ghost,
      pending: view.engine.pending,
      alive: view.alive,
      practice: view.practice,
      bot: view.bot,
      botTier: view.botTier,
      score: view.engine.score,
      lines: view.engine.lines,
      level: view.engine.level,
      combo: view.engine.combo,
      queue: view.engine.queue,
      slots: view.engine.slots,
      connected: true,
      rank: this.rankFor(view.id),
      rankIndex: this.rankIndexFor(view.id),
      rp: this.rpFor(view.id)
    }));
  }

  snapshot(id: string): EngineSnapshot | null {
    return this.room.views().find((view) => view.id === id)?.engine ?? null;
  }
}

/** Bot ladder rank: seeded from the nickname so it never flickers. */
export function botRankIndex(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return hash % 13;
}

export function botRankName(name: string): string {
  return RANKS[botRankIndex(name)];
}

function maxPlayersFor(teamMode: TeamMode): number {
  if (teamMode === 'team2') return 4;
  return 6;
}

export function buildLocalPlayers(
  teamMode: TeamMode,
  nickname: string,
  botCount = 0,
  avatarId: AvatarId = DEFAULT_AVATAR_ID
): Array<{ name: string; avatarId?: AvatarId; bot: boolean }> {
  const max = maxPlayersFor(teamMode);
  const players: Array<{ name: string; avatarId?: AvatarId; bot: boolean }> = [
    { name: nickname || '플레이어', avatarId: isAvatarId(avatarId) ? avatarId : DEFAULT_AVATAR_ID, bot: false }
  ];
  for (let i = 1; i <= Math.min(botCount, max - 1); i++) {
    const identity = pickAiIdentity(players.map((p) => p.name), i);
    players.push({ name: identity.name, avatarId: identity.avatarId, bot: true });
  }
  return players;
}

/**
 * Client-side room directory used when there is no WebSocket server. It keeps
 * the Lobby → Room → Arena flow identical to online play: list rooms, create
 * one, join one, fill empty slots with AI and start.
 *
 * A small `AiWorld` runs beside it: a few rooms where AI players start and
 * finish real matches on their own, so the lobby and the 접속자 list are alive
 * the moment the player arrives.
 */
export class LocalHub {
  private matches: LocalMatch[] = [];
  private readonly ai = new AiWorld();

  /** Advances the autonomous AI rooms (called once per frame). */
  update(dt: number): void {
    this.ai.update(dt);
  }

  /** AI players currently seated in the living AI rooms (접속자 list rows). */
  aiUsers(): OnlineUser[] {
    return this.ai.users();
  }

  /** Career record of an AI opponent (seeded, then updated by AI matches). */
  aiRecordFor(name: string): AiRecord | null {
    return this.ai.recordFor(name);
  }

  /* ---------------- AI 운영 관리 (local AI world) ---------------- */

  /** Live 운영 관리 snapshot of the browser AI world. */
  aiState(): AiOpsState {
    return this.ai.state();
  }

  setAiSettings(patch: { autoCreate?: boolean; targetRooms?: number; targetWaiting?: number }): AiOpsState {
    return this.ai.setSettings(patch);
  }

  setAiCharacter(name: string, patch: { tier?: number; persona?: AiPersona }): AiOpsState {
    return this.ai.setCharacter(name, patch);
  }

  createAiRoom(): AiOpsState {
    this.ai.createRoom();
    return this.ai.state();
  }

  dissolveAiRoom(id: string): AiOpsState {
    this.ai.dissolve(id);
    return this.ai.state();
  }

  startAiMatch(id: string): AiOpsState {
    this.ai.startMatch(id);
    return this.ai.state();
  }

  /** AI rooms the player can walk into (one open seat, any status). */
  get aiRooms() {
    return this.ai.rooms;
  }

  list(): RoomState[] {
    return [
      ...this.ai.roomStates(),
      ...this.matches.filter((match) => match.status !== 'finished').map((match) => match.roomState())
    ];
  }

  get all(): LocalMatch[] {
    return this.matches.slice();
  }

  create(
    name: string,
    mode: GameMode,
    teamMode: TeamMode,
    seed?: number,
    botCount = 0,
    channel: ChannelKind = 'free'
  ): LocalMatch {
    const nickname = profileStore.value.nickname || '플레이어';
    const match = new LocalMatch({
      name: name || `${nickname}의 방`,
      mode,
      teamMode,
      players: buildLocalPlayers(teamMode, nickname, botCount, profileStore.value.avatarId),
      seed: seed ?? Math.floor(Math.random() * 0xffffff),
      channel
    });
    this.matches.push(match);
    return match;
  }

  /**
   * Joins a room by id: one of my own rooms, or an AI room — joining an AI
   * room seeds a normal room with the same AI roster and the AI world spawns
   * a replacement so the lobby never loses a room.
   */
  join(id: string): LocalMatch | null {
    const match = this.matches.find((m) => m.id === id) ?? null;
    if (match) {
      match.renameSelf(profileStore.value.nickname || '플레이어');
      return match;
    }
    const entry = this.ai.find(id);
    if (!entry) return null;
    const max = maxPlayersFor(entry.teamMode);
    const bots = entry.room.players
      .filter((player) => player.bot)
      .slice(0, max - 1)
      .map((player) => ({ name: player.name, avatarId: player.avatarId, bot: true, rankIndex: player.rankIndex }));
    this.ai.take(id);
    const joined = new LocalMatch({
      name: entry.name,
      mode: entry.mode,
      teamMode: entry.teamMode,
      players: [
        {
          name: profileStore.value.nickname || '플레이어',
          avatarId: profileStore.value.avatarId,
          bot: false
        },
        ...bots
      ],
      channel: entry.channel
    });
    this.matches.push(joined);
    return joined;
  }

  remove(id: string): void {
    this.matches = this.matches.filter((m) => m.id !== id);
  }

  removeFinished(): void {
    this.matches = this.matches.filter((m) => m.status !== 'finished');
  }
}
