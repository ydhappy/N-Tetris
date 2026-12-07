import {
  AiController,
  aiOptionsFor,
  aiPersonaForName,
  aiPersonaProfile,
  aiTierForRank,
  clampAiTier,
  isAiPersona,
  type AiPersona
} from './ai.js';
import { GameEngine } from './engine.js';
import {
  DEFAULT_AVATAR_ID,
  isAiNickname,
  isAvatarId,
  pickAiIdentity,
  pickBotRank,
  validateNickname,
  type AvatarId
} from './identity.js';
import { ITEMS, isOpponentItem, isSelfItem } from './items.js';
import type { ChannelKind, EffectEvent, InputAction, RoomPlayer, RoomState, TeamMode } from './protocol.js';
import type { EngineSnapshot, GameMode, ItemCode } from './types.js';
import { Rng } from './rng.js';

/**
 * A complete match that runs entirely inside the browser: one human on slot 1,
 * AI bots filling the numbered slots. It drives the exact same `GameEngine` the
 * server uses (60 Hz ticks, 7-bag, SRS, garbage, items), so the game is fully
 * playable when hosted statically on GitHub Pages with no WebSocket server.
 *
 * The room host owns the AI roster: adding a bot to an empty slot, removing a
 * bot and changing its difficulty are rejected for anyone else, exactly like
 * the Node server does it.
 */

export const BOT_ITEM_DELAY_MS = 6000;
export const PRACTICE_RESTART_MS = 1200;

export interface LocalPlayerConfig {
  name: string;
  avatarId?: AvatarId;
  bot?: boolean;
  /** Company rank 0..12. For a bot it also decides its AI tier. */
  rankIndex?: number;
  /** AI difficulty 1..7 (bots only; defaults from the company rank). */
  aiTier?: number;
  /** AI play style (bots only; defaults from the nickname). */
  persona?: AiPersona;
}

export interface LocalRoomOptions {
  mode: GameMode;
  teamMode: TeamMode;
  /** Slot 1 first. 1..6 entries; a single human plus bots is the normal case. */
  players: LocalPlayerConfig[];
  seed?: number;
  channel?: ChannelKind;
}

export interface LocalPlayerView {
  id: string;
  name: string;
  avatarId: AvatarId;
  slot: number;
  team: number;
  bot: boolean;
  /** Company rank 0..12 (bots: their ladder rank, humans: their profile rank). */
  rankIndex: number;
  /** AI tier 1..7 for a bot, null for a human. */
  botTier: number | null;
  /** AI play style for a bot. */
  persona: AiPersona | null;
  practice: boolean;
  alive: boolean;
  engine: EngineSnapshot;
}

export interface LocalMatchResult {
  winnerSlots: number[];
  ranking: Array<{
    id: string;
    name: string;
    slot: number;
    score: number;
    lines: number;
    /** Highest combo of the match (shown in the result table). */
    maxCombo: number;
    alive: boolean;
  }>;
}

export interface LocalPlayer {
  id: string;
  name: string;
  avatarId: AvatarId;
  slot: number;
  team: number;
  bot: boolean;
  rankIndex: number;
  /** AI difficulty 1..7 (bots only). */
  aiTier: number;
  /** AI play style (bots only). */
  persona: AiPersona;
  engine: GameEngine | null;
  ai: AiController | null;
  itemTimer: number;
}

export interface RoomActionResult {
  ok: boolean;
  reason?: string;
}

function maxPlayersFor(teamMode: TeamMode): number {
  if (teamMode === 'team2') return 4;
  return 6;
}

function teamFor(slotIndex: number, teamMode: TeamMode): number {
  if (teamMode === 'solo') return -1;
  return slotIndex % 2;
}

export class LocalRoomEngine {
  readonly mode: GameMode;
  readonly teamMode: TeamMode;
  readonly maxPlayers: number;
  readonly channel: ChannelKind;
  /** Fixed-length slot table: index 0 is slot 1. */
  private readonly slots: Array<LocalPlayer | null>;
  status: 'waiting' | 'playing' | 'finished' = 'waiting';
  selfId = 'local-1';
  seed = 0;

  private rng: Rng;
  private practiceEngine: GameEngine | null = null;
  private practiceTimer = 0;
  private effects: EffectEvent[] = [];
  private result: LocalMatchResult | null = null;

  constructor(options: LocalRoomOptions) {
    this.mode = options.mode;
    this.teamMode = options.teamMode;
    this.channel = options.channel ?? 'free';
    this.seed = options.seed ?? Math.floor(Math.random() * 0xffffff);
    this.rng = new Rng(this.seed ^ 0x9e3779b9);
    this.maxPlayers = maxPlayersFor(options.teamMode);

    this.slots = new Array<LocalPlayer | null>(this.maxPlayers).fill(null);
    const configs = options.players.slice(0, this.maxPlayers);
    configs.forEach((config, index) => {
      this.slots[index] = this.makePlayer(index, config);
    });
    this.selfId = this.slots[0]?.id ?? 'local-1';
  }

  private makePlayer(index: number, config: LocalPlayerConfig): LocalPlayer {
    const bot = !!config.bot;
    // Bots always wear one of the reserved AI identities; a human keeps the
    // mini-character chosen on the first-visit screen.
    const fallback = bot ? pickAiIdentity([], index) : { name: '플레이어', avatarId: DEFAULT_AVATAR_ID };
    const name = bot && !isAiNickname(config.name) ? fallback.name : config.name || fallback.name;
    const usedRanks = this.players.map((player) => player.rankIndex);
    const rankIndex =
      typeof config.rankIndex === 'number' && Number.isFinite(config.rankIndex)
        ? Math.max(0, Math.min(12, Math.floor(config.rankIndex)))
        : bot
          ? pickBotRank(usedRanks, index)
          : 0;
    return {
      id: `local-${index + 1}`,
      name: name.replace(/\s+/g, ' ').trim().slice(0, 14),
      avatarId: isAvatarId(config.avatarId) ? config.avatarId : fallback.avatarId,
      slot: index + 1,
      team: teamFor(index, this.teamMode),
      bot,
      rankIndex,
      aiTier: bot ? clampAiTier(config.aiTier ?? aiTierForRank(rankIndex)) : 1,
      persona: bot
        ? isAiPersona(config.persona)
          ? config.persona
          : aiPersonaForName(name || fallback.name)
        : 'stable',
      engine: null,
      ai: null,
      itemTimer: 0
    };
  }

  /** Active players, ordered by slot (holes from removed bots are skipped). */
  get players(): LocalPlayer[] {
    const list: LocalPlayer[] = [];
    for (const player of this.slots) if (player) list.push(player);
    return list;
  }

  /** The local human is always the host of a browser room. */
  get hostId(): string {
    return this.selfId;
  }

  get self(): LocalPlayer | undefined {
    return this.slots.find((player) => player?.id === this.selfId) ?? undefined;
  }

  private playerAt(slot: number): LocalPlayer | null {
    if (slot < 1 || slot > this.maxPlayers) return null;
    return this.slots[slot - 1] ?? null;
  }

  /* ------------------------------------------------------------------ *
   * host AI management
   * ------------------------------------------------------------------ */

  private assertHost(requesterId: string): RoomActionResult {
    if (requesterId !== this.hostId) return { ok: false, reason: '방장만 AI를 관리할 수 있습니다' };
    if (this.status !== 'waiting') return { ok: false, reason: '대기 중에만 AI를 관리할 수 있습니다' };
    return { ok: true };
  }

  /** Adds a bot to a specific slot (or the first empty slot). Its rank, and
   * therefore its AI tier, is assigned from the unused ladder ranks. */
  addBot(
    slot: number | undefined,
    requesterId: string,
    rankIndex?: number,
    profile?: { tier?: number; persona?: AiPersona }
  ): RoomActionResult {
    const allowed = this.assertHost(requesterId);
    if (!allowed.ok) return allowed;

    let index = -1;
    if (typeof slot === 'number' && slot >= 1 && slot <= this.maxPlayers) {
      index = slot - 1;
      if (this.slots[index]) return { ok: false, reason: '이미 사용 중인 자리입니다' };
    } else {
      index = this.slots.findIndex((player) => player === null);
      if (index < 0) return { ok: false, reason: '빈 자리가 없습니다' };
    }

    const used = new Set(this.players.map((player) => player.name));
    const identity = pickAiIdentity(used, index + this.players.length);
    const rank = typeof rankIndex === 'number' ? rankIndex : pickBotRank(this.players.map((p) => p.rankIndex), index);
    this.slots[index] = this.makePlayer(index, {
      name: identity.name,
      avatarId: identity.avatarId,
      bot: true,
      rankIndex: rank,
      aiTier: profile?.tier,
      persona: profile?.persona
    });
    return { ok: true };
  }

  /**
   * AI 운영 관리: changes a seated bot's difficulty/persona in place. A match
   * already running swaps in a fresh controller, so the change is felt at once.
   */
  setBotProfile(slot: number, profile: { tier?: number; persona?: AiPersona }): RoomActionResult {
    const player = this.playerAt(slot);
    if (!player) return { ok: false, reason: '빈 자리입니다' };
    if (!player.bot) return { ok: false, reason: 'AI가 아닙니다' };
    if (profile.tier !== undefined) player.aiTier = clampAiTier(profile.tier, player.aiTier);
    if (isAiPersona(profile.persona)) player.persona = profile.persona;
    if (player.engine) player.ai = new AiController(player.engine, aiOptionsFor(player.aiTier, player.persona));
    return { ok: true };
  }

  /** Fills every empty slot with a bot (used by 게임시작). */
  fillEmptyWithBots(): number {
    let added = 0;
    this.slots.forEach((player, index) => {
      if (player) return;
      const identity = pickAiIdentity(
        this.players.map((p) => p.name),
        index + added
      );
      this.slots[index] = this.makePlayer(index, {
        name: identity.name,
        avatarId: identity.avatarId,
        bot: true
      });
      added++;
    });
    return added;
  }

  /**
   * Seats a second human (a guest tab joined over BroadcastChannel, or a
   * player connected to the Node server). Returns the new player or null when
   * the room is full / already playing.
   */
  addHuman(name: string, avatarId?: AvatarId, rankIndex = 0): LocalPlayer | null {
    if (this.status !== 'waiting') return null;
    const index = this.slots.findIndex((player) => player === null);
    if (index < 0) return null;
    const check = validateNickname(name, { allowEmpty: true });
    const clean = check.ok && check.value ? check.value : '플레이어';
    const player = this.makePlayer(index, {
      name: clean,
      avatarId,
      bot: false,
      rankIndex
    });
    this.slots[index] = player;
    return player;
  }

  /** Removes a human guest (a tab closed or left). The host cannot be removed. */
  removeHuman(playerId: string): RoomActionResult {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return { ok: false, reason: '없는 플레이어입니다' };
    if (player.id === this.selfId) return { ok: false, reason: '방장은 나갈 수 없습니다' };
    if (player.bot) return { ok: false, reason: 'AI는 내보낼 수 있습니다' };
    this.slots[player.slot - 1] = null;
    return { ok: true };
  }

  /** True when a person (not a bot) is seated in this room. */
  get hasHuman(): boolean {
    return this.players.some((player) => !player.bot);
  }

  /**
   * Seats a person in a room that was running with AI only (the player just
   * walked into an AI room from the lobby). The room drops back to the waiting
   * state so the newcomer is on the same footing as everyone else: an empty
   * seat is used, or the weakest bot steps aside when the room is full.
   */
  claimForHuman(name: string, avatarId?: AvatarId, rankIndex = 0): LocalPlayer | null {
    if (this.status !== 'waiting') this.returnToWaiting();
    let index = this.slots.findIndex((player) => player === null);
    if (index < 0) {
      let weakest = -1;
      this.slots.forEach((player, slotIndex) => {
        if (!player?.bot) return;
        if (weakest < 0 || player.rankIndex < (this.slots[weakest] as LocalPlayer).rankIndex) weakest = slotIndex;
      });
      index = weakest;
    }
    if (index < 0) return null;
    const check = validateNickname(name, { allowEmpty: true });
    const clean = check.ok && check.value ? check.value : '플레이어';
    const player = this.makePlayer(index, { name: clean, avatarId, bot: false, rankIndex });
    this.slots[index] = player;
    this.selfId = player.id;
    return player;
  }

  removeBot(slot: number, requesterId: string): RoomActionResult {
    const allowed = this.assertHost(requesterId);
    if (!allowed.ok) return allowed;
    const player = this.playerAt(slot);
    if (!player) return { ok: false, reason: '빈 자리입니다' };
    if (!player.bot) return { ok: false, reason: '사람 플레이어는 내보낼 수 없습니다' };
    this.slots[slot - 1] = null;
    return { ok: true };
  }

  /* ------------------------------------------------------------------ *
   * lifecycle
   * ------------------------------------------------------------------ */

  start(seed?: number): void {
    if (typeof seed === 'number') {
      this.seed = seed;
      this.rng = new Rng(seed ^ 0x9e3779b9);
    }
    this.status = 'playing';
    this.result = null;
    this.practiceEngine = null;
    this.practiceTimer = 0;
    this.effects = [];

    this.players.forEach((player) => {
      player.engine = new GameEngine({ mode: this.mode, seed: this.seed + player.slot * 7919 });
      player.ai = player.bot
        ? new AiController(player.engine, aiOptionsFor(player.aiTier, player.persona))
        : null;
      player.itemTimer = 0;
      player.engine.drain();
    });
  }

  /** Classic even-team check: 2:2 needs 4 players, 3:3 needs 6, teams equal. */
  canStart(): RoomActionResult {
    if (this.status !== 'waiting') return { ok: false, reason: '이미 진행 중인 방입니다' };
    if (this.players.length < 2) return { ok: false, reason: '플레이어가 2명 이상이어야 시작할 수 있습니다' };
    if (this.teamMode === 'solo') return { ok: true };

    const size = this.teamMode === 'team2' ? 2 : 3;
    if (this.players.length !== size * 2) {
      return { ok: false, reason: `팀전은 ${size}:${size} 인원(총 ${size * 2}명)이 맞아야 시작할 수 있습니다` };
    }
    const counts = [0, 0];
    for (const player of this.players) counts[player.team]++;
    if (counts[0] !== counts[1]) return { ok: false, reason: '팀 인원이 맞지 않습니다' };
    return { ok: true };
  }

  /** Rebuilds every board for a rematch; the room layout is kept. */
  restart(seed?: number): void {
    this.start(seed ?? Math.floor(Math.random() * 0xffffff));
  }

  /**
   * Returns the room to its waiting state after a match, keeping the roster
   * (humans and AI) so everyone can immediately press 게임시작 again. The room
   * itself is deleted only when its last human leaves (`LocalHub`/client).
   */
  returnToWaiting(): void {
    this.status = 'waiting';
    this.practiceEngine = null;
    this.practiceTimer = 0;
    this.effects = [];
    this.result = null;
    for (const player of this.players) {
      player.engine = null;
      player.ai = null;
      player.itemTimer = 0;
    }
  }

  /** Renames the local human, refusing nicknames reserved for AI bots. */
  setSelfName(name: string): RoomActionResult {
    const check = validateNickname(name);
    if (!check.ok) return { ok: false, reason: check.message };
    if (!this.self) return { ok: false, reason: '플레이어를 찾을 수 없습니다' };
    this.self.name = check.value;
    return { ok: true };
  }

  /** Changes the local human's mini-character. */
  setSelfAvatar(avatarId: AvatarId): RoomActionResult {
    if (!isAvatarId(avatarId)) return { ok: false, reason: '없는 캐릭터입니다' };
    if (!this.self) return { ok: false, reason: '플레이어를 찾을 수 없습니다' };
    this.self.avatarId = avatarId;
    return { ok: true };
  }

  /* ------------------------------------------------------------------ *
   * game loop
   * ------------------------------------------------------------------ */

  update(dt: number): void {
    if (this.status === 'playing') {
      for (const player of this.players) {
        const engine = player.engine;
        if (!engine || !engine.alive) continue;
        player.ai?.update(dt);
        engine.tick(dt);
        for (const event of engine.drain()) this.handleEvent(player, event);
        if (player.bot) this.botItems(player);
      }
      this.tickPractice(dt);
      this.checkFinished();
    } else {
      this.tickPractice(dt);
    }
  }

  private tickPractice(dt: number): void {
    const engine = this.practiceEngine;
    if (!engine) return;
    if (!engine.alive) {
      this.practiceTimer += dt;
      if (this.practiceTimer >= PRACTICE_RESTART_MS) this.restartPractice();
      return;
    }
    engine.tick(dt);
    // Practice events are shown as effects but never routed to live players.
    for (const event of engine.drain()) {
      switch (event.type) {
        case 'clear':
          this.effects.push({
            t: 'clear',
            playerId: this.selfId,
            lines: event.lines,
            label: event.label,
            points: event.points
          });
          break;
        case 'garbage':
          this.effects.push({ t: 'garbage', playerId: this.selfId, lines: event.lines });
          break;
        case 'gameOver':
          this.effects.push({ t: 'ko', playerId: this.selfId });
          break;
        default:
          // attack / item events from practice are intentionally swallowed
          break;
      }
    }
  }

  private handleEvent(player: LocalPlayer, event: ReturnType<GameEngine['drain']>[number]): void {
    switch (event.type) {
      case 'clear':
        this.effects.push({
          t: 'clear',
          playerId: player.id,
          lines: event.lines,
          label: event.label,
          points: event.points
        });
        break;
      case 'garbage':
        this.effects.push({ t: 'garbage', playerId: player.id, lines: event.lines });
        break;
      case 'itemGain':
        this.effects.push({ t: 'itemGain', playerId: player.id, code: event.code });
        break;
      case 'attack':
        this.routeAttack(player, event.amount);
        break;
      case 'gameOver':
        this.effects.push({ t: 'ko', playerId: player.id });
        break;
      default:
        break;
    }
  }

  /* ------------------------------------------------------------------ *
   * attacks & items
   * ------------------------------------------------------------------ */

  private isEnemy(a: LocalPlayer, b: LocalPlayer): boolean {
    if (a.id === b.id) return false;
    if (this.teamMode === 'solo') return true;
    return a.team !== b.team;
  }

  private aliveEnemies(player: LocalPlayer): LocalPlayer[] {
    return this.players.filter(
      (other) => other.engine !== null && other.engine.alive && this.isEnemy(player, other)
    );
  }

  private routeAttack(from: LocalPlayer, amount: number): void {
    if (amount <= 0) return;
    const enemies = this.aliveEnemies(from);
    if (enemies.length === 0) return;
    // 공격형 AI presses the strongest opponent; the others pick at random.
    const focus = from.bot ? aiPersonaProfile(from.persona).focus : 0;
    let target: LocalPlayer;
    if (focus > 0 && this.rng.next() < focus) {
      target = enemies.reduce((best, enemy) =>
        (enemy.engine?.score ?? 0) > (best.engine?.score ?? 0) ? enemy : best
      , enemies[0]);
    } else {
      target = enemies[this.rng.int(enemies.length)];
    }
    target.engine?.receiveGarbage(amount);
    this.effects.push({ t: 'attack', fromId: from.id, toId: target.id, amount });
  }

  private botItems(bot: LocalPlayer): void {
    if (this.mode !== 'item' || !bot.engine || bot.engine.items.length === 0) return;
    bot.itemTimer += 16;
    if (bot.itemTimer < BOT_ITEM_DELAY_MS) return;
    bot.itemTimer = 0;
    const code = bot.engine.items[0];
    if (isOpponentItem(code)) {
      const enemies = this.aliveEnemies(bot);
      if (enemies.length === 0) return;
      const target = enemies[this.rng.int(enemies.length)];
      this.applyOutgoingItem(bot, target);
      return;
    }
    // Self-only items fire on the bot's own board straight away.
    bot.engine.useItem(0, true);
  }

  private applyOutgoingItem(from: LocalPlayer, to: LocalPlayer): void {
    if (!from.engine || !to.engine) return;
    const outcome = from.engine.useItem(0, false);
    if (!outcome.ok || !outcome.outgoing) return;
    const code = outcome.outgoing.code;
    if (code === 'S') {
      const fromBoard = from.engine.replaceBoard(to.engine.board);
      to.engine.replaceBoard(fromBoard);
    } else {
      to.engine.receiveItem(code);
    }
    this.effects.push({ t: 'item', fromId: from.id, toId: to.id, code });
  }

  get selfAlive(): boolean {
    return !!this.self?.engine?.alive;
  }

  get inPractice(): boolean {
    return this.practiceEngine !== null;
  }

  /** Uses the leftmost (oldest) item on a numbered slot, or on self. */
  useItem(targetSlot: number): { ok: boolean; reason?: string } {
    if (this.status !== 'playing') return { ok: false, reason: '게임이 진행 중이 아닙니다' };
    if (this.mode !== 'item') return { ok: false, reason: '아이템전에서만 사용할 수 있습니다' };
    const self = this.self;
    if (!self?.engine) return { ok: false, reason: '게임이 진행 중이 아닙니다' };
    if (!self.engine.alive) {
      return { ok: false, reason: '탈락 후에는 연습게임에서만 플레이할 수 있습니다' };
    }
    if (this.practiceEngine) {
      return { ok: false, reason: '연습 중에는 아이템이 적용되지 않습니다' };
    }
    if (self.engine.items.length === 0) return { ok: false, reason: '아이템이 없습니다' };

    const target = this.playerAt(targetSlot);
    if (!target) return { ok: false, reason: '없는 슬롯입니다' };

    if (target.id === self.id) {
      const outcome = self.engine.useItem(0, true);
      if (!outcome.ok) return { ok: false, reason: outcome.message ?? '사용할 수 없습니다' };
      this.effects.push({ t: 'item', fromId: self.id, toId: null, code: outcome.code as ItemCode });
      return { ok: true };
    }

    // A self-only item never needs a target: it fires from the item bar.
    if (isSelfItem(self.engine.items[0])) {
      return { ok: false, reason: '아이템칸을 누르면 바로 사용됩니다' };
    }

    if (!target.engine || !target.engine.alive) return { ok: false, reason: '대상이 이미 탈락했습니다' };
    if (!this.isEnemy(self, target)) return { ok: false, reason: '같은 팀에는 사용할 수 없습니다' };
    this.applyOutgoingItem(self, target);
    return { ok: true };
  }

  /** Uses the oldest item on my own board (self items fire immediately). */
  useItemSelf(): { ok: boolean; reason?: string } {
    if (this.status !== 'playing') return { ok: false, reason: '게임이 진행 중이 아닙니다' };
    if (this.mode !== 'item') return { ok: false, reason: '아이템전에서만 사용할 수 있습니다' };
    const self = this.self;
    if (!self?.engine) return { ok: false, reason: '게임이 진행 중이 아닙니다' };
    if (!self.engine.alive) return { ok: false, reason: '탈락 후에는 연습게임에서만 플레이할 수 있습니다' };
    if (this.practiceEngine) return { ok: false, reason: '연습 중에는 아이템이 적용되지 않습니다' };
    if (self.engine.items.length === 0) return { ok: false, reason: '아이템이 없습니다' };
    const code = self.engine.items[0];
    if (!isSelfItem(code)) {
      return { ok: false, reason: `${ITEMS[code].name}은(는) 상대 화면을 눌러 사용합니다` };
    }
    const outcome = self.engine.useItem(0, true);
    if (!outcome.ok) return { ok: false, reason: outcome.message ?? '사용할 수 없습니다' };
    this.effects.push({ t: 'item', fromId: self.id, toId: null, code: outcome.code as ItemCode });
    return { ok: true };
  }

  /* ------------------------------------------------------------------ *
   * input
   * ------------------------------------------------------------------ */

  input(action: InputAction): void {
    const engine = this.practiceEngine ?? this.self?.engine ?? null;
    if (!engine || !engine.alive) return;
    this.applyAction(engine, action);
  }

  /** Input from a seated guest (BroadcastChannel / second tab). */
  inputFrom(playerId: string, action: InputAction): void {
    if (this.status !== 'playing') return;
    const player = this.players.find((p) => p.id === playerId);
    if (!player?.engine || !player.engine.alive) return;
    this.applyAction(player.engine, action);
  }

  /** A guest uses an item on a numbered slot. */
  useItemAs(playerId: string, targetSlot: number): RoomActionResult {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return { ok: false, reason: '없는 플레이어입니다' };
    if (this.status !== 'playing') return { ok: false, reason: '게임이 진행 중이 아닙니다' };
    if (this.mode !== 'item') return { ok: false, reason: '아이템전에서만 사용할 수 있습니다' };
    if (!player.engine || !player.engine.alive) return { ok: false, reason: '탈락했습니다' };
    if (player.engine.items.length === 0) return { ok: false, reason: '아이템이 없습니다' };
    const target = this.playerAt(targetSlot);
    if (!target?.engine || !target.engine.alive) return { ok: false, reason: '대상이 없습니다' };
    if (target.id === player.id) {
      const outcome = player.engine.useItem(0, true);
      if (!outcome.ok) return { ok: false, reason: outcome.message ?? '사용할 수 없습니다' };
      this.effects.push({ t: 'item', fromId: player.id, toId: null, code: outcome.code as ItemCode });
      return { ok: true };
    }
    if (isSelfItem(player.engine.items[0])) {
      return { ok: false, reason: '나에게만 사용하는 아이템입니다' };
    }
    if (!this.isEnemy(player, target)) return { ok: false, reason: '같은 팀에는 사용할 수 없습니다' };
    this.applyOutgoingItem(player, target);
    return { ok: true };
  }

  private applyAction(engine: GameEngine, action: InputAction): void {
    switch (action.type) {
      case 'move':
        engine.move(action.dir === -1 ? -1 : 1);
        break;
      case 'rotate':
        engine.rotate(action.dir === -1 ? -1 : 1);
        break;
      case 'softDrop':
        engine.softDrop();
        break;
      case 'hardDrop':
        engine.hardDrop();
        break;
      default:
        break;
    }
  }

  /* ------------------------------------------------------------------ *
   * practice after a KO
   * ------------------------------------------------------------------ */

  beginPractice(): boolean {
    if (this.status !== 'playing') return false;
    if (!this.self || this.self.engine?.alive) return false;
    if (this.practiceEngine) return true;
    this.restartPractice();
    return true;
  }

  private restartPractice(): void {
    this.practiceEngine = new GameEngine({ mode: 'normal', seed: this.seed + 104729 });
    this.practiceEngine.drain();
    this.practiceTimer = 0;
  }

  /* ------------------------------------------------------------------ *
   * finishing
   * ------------------------------------------------------------------ */

  private checkFinished(): void {
    if (this.status !== 'playing') return;
    // A one-player room is the endless practice board: it never "wins".
    if (this.teamMode === 'solo' && this.players.length <= 1) return;
    const alive = this.players.filter((p) => p.engine?.alive);
    let finished = false;
    if (this.teamMode === 'solo') {
      finished = alive.length <= 1;
    } else {
      finished = alive.length === 0 || new Set(alive.map((p) => p.team)).size <= 1;
    }
    if (!finished) return;

    this.status = 'finished';
    const winnerSlots =
      this.teamMode === 'solo'
        ? alive.slice(0, 1).map((p) => p.slot)
        : this.players.filter((p) => alive.some((a) => a.team === p.team)).map((p) => p.slot);

    const ranking = this.players
      .map((p) => ({
        id: p.id,
        name: p.name,
        slot: p.slot,
        score: p.engine?.score ?? 0,
        lines: p.engine?.lines ?? 0,
        maxCombo: p.engine?.maxCombo ?? 0,
        alive: !!p.engine?.alive
      }))
      .sort((a, b) => b.score - a.score);

    this.result = { winnerSlots, ranking };
  }

  takeResult(): LocalMatchResult | null {
    const result = this.result;
    this.result = null;
    return result;
  }

  /* ------------------------------------------------------------------ *
   * views
   * ------------------------------------------------------------------ */

  /** Effects produced since the last call (routing, item use, KOs). */
  drainEffects(): EffectEvent[] {
    const list = this.effects;
    this.effects = [];
    return list;
  }

  views(): LocalPlayerView[] {
    const views: LocalPlayerView[] = [];
    for (const player of this.players) {
      const practice = player.id === this.selfId && this.practiceEngine !== null;
      const engine = practice ? this.practiceEngine : player.engine;
      if (!engine) continue;
      views.push({
        id: player.id,
        name: player.name,
        avatarId: player.avatarId,
        slot: player.slot,
        team: player.team,
        bot: player.bot,
        rankIndex: player.rankIndex,
        botTier: player.bot ? player.aiTier : null,
        persona: player.bot ? player.persona : null,
        practice,
        alive: practice ? true : engine.alive,
        engine: engine.snapshot()
      });
    }
    return views;
  }

  /** Local room state for the room screen (reuses the server room shape). */
  roomState(name: string): RoomState {
    const players: RoomPlayer[] = this.players.map((player) => ({
      id: player.id,
      name: player.name,
      avatarId: player.avatarId,
      slot: player.slot,
      team: player.team,
      ready: player.bot || player.id === this.selfId,
      isHost: player.id === this.selfId,
      isBot: player.bot,
      rankIndex: player.rankIndex,
      botRank: player.bot ? player.rankIndex : null,
      aiTier: player.bot ? player.aiTier : null,
      persona: player.bot ? player.persona : null,
      connected: true
    }));
    return {
      id: 'local',
      name,
      mode: this.mode,
      teamMode: this.teamMode,
      channel: this.channel,
      maxPlayers: this.maxPlayers,
      playerCount: players.length,
      status: this.status,
      hostId: this.hostId,
      players
    };
  }

  /** 1-based placement of the human in the final ranking. */
  selfPlacement(): number {
    const result = this.result;
    if (!result) return 1;
    const index = result.ranking.findIndex((row) => row.id === this.selfId);
    return index < 0 ? result.ranking.length : index + 1;
  }
}
