import {
  LocalRoomEngine,
  RANKS,
  rankProgress,
  type AiLevel,
  type ChannelKind,
  type EffectEvent,
  type EngineSnapshot,
  type InputAction,
  type LocalMatchResult,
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
    players: Array<{ name: string; bot?: boolean; level?: AiLevel }>;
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
    const self = this.room.players[0];
    if (self) self.name = (name || '플레이어').slice(0, 14);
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

  /* Host AI management (the room engine enforces host-only permission). */
  addBot(slot: number | undefined, level: AiLevel): RoomActionResult {
    return this.room.addBot(slot, level, this.room.hostId);
  }

  removeBot(slot: number): RoomActionResult {
    return this.room.removeBot(slot, this.room.hostId);
  }

  setBotLevel(slot: number, level: AiLevel): RoomActionResult {
    return this.room.setBotLevel(slot, level, this.room.hostId);
  }

  /** Fills the empty slots before 게임시작, like the classic lobby. */
  fillWithAi(level: AiLevel = 'normal'): number {
    return this.room.fillEmptyWithBots(level);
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
    if (player?.bot) return botRankIndex(player.name);
    if (player) return rankProgress(profileStore.value.rank.rp).index;
    return null;
  }

  rpFor(id: string): number | null {
    return id === this.selfId ? profileStore.value.rank.rp : null;
  }

  views(): PlayerView[] {
    return this.room.views().map((view) => ({
      id: view.id,
      name: view.name,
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
      botLevel: view.botLevel,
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

const BOT_NAMES = ['네오', '루나', '제트', '코코', '버디'];

export function botRankIndex(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  // Bots start around 사원 and reach 차장 so the room looks populated.
  return 1 + (hash % 6);
}

export function botRankName(name: string): string {
  return RANKS[botRankIndex(name)];
}

function maxPlayersFor(teamMode: TeamMode): number {
  if (teamMode === 'team2') return 4;
  return 6;
}

export function buildLocalPlayers(teamMode: TeamMode, nickname: string, botCount = 0): Array<{ name: string; bot: boolean }> {
  const max = maxPlayersFor(teamMode);
  const players: Array<{ name: string; bot: boolean }> = [{ name: nickname || '플레이어', bot: false }];
  for (let i = 1; i <= Math.min(botCount, max - 1); i++) {
    players.push({ name: BOT_NAMES[(i - 1) % BOT_NAMES.length], bot: true });
  }
  return players;
}

/**
 * Client-side room directory used when there is no WebSocket server. It keeps
 * the Lobby → Room → Arena flow identical to online play: list rooms, create
 * one, join one, fill empty slots with AI and start.
 */
export class LocalHub {
  private matches: LocalMatch[] = [];

  constructor() {
    this.seedDefaults();
  }

  private seedDefaults(): void {
    const presets: Array<{ name: string; mode: GameMode; teamMode: TeamMode; seed: number; channel: ChannelKind }> = [
      { name: '초보 아이템 개인전', mode: 'item', teamMode: 'solo', seed: 101, channel: 'beginner' },
      { name: '등급 노템 3:3 팀전', mode: 'normal', teamMode: 'team3', seed: 202, channel: 'ranked' },
      { name: '자유 2:2 팀전', mode: 'item', teamMode: 'team2', seed: 303, channel: 'free' }
    ];
    for (const preset of presets) {
      this.create(preset.name, preset.mode, preset.teamMode, preset.seed, 5, preset.channel);
    }
  }

  list(): RoomState[] {
    return this.matches
      .filter((match) => match.status !== 'finished')
      .map((match) => match.roomState());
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
      players: buildLocalPlayers(teamMode, nickname, botCount),
      seed: seed ?? Math.floor(Math.random() * 0xffffff),
      channel
    });
    this.matches.push(match);
    return match;
  }

  join(id: string): LocalMatch | null {
    const match = this.matches.find((m) => m.id === id) ?? null;
    if (!match) return null;
    match.renameSelf(profileStore.value.nickname || '플레이어');
    return match;
  }

  remove(id: string): void {
    this.matches = this.matches.filter((m) => m.id !== id);
  }

  removeFinished(): void {
    this.matches = this.matches.filter((m) => m.status !== 'finished');
  }
}
