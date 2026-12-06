import { AiController } from './ai.js';
import { GameEngine } from './engine.js';
import { ITEMS } from './items.js';
import type { EffectEvent, InputAction, RoomPlayer, RoomState, TeamMode } from './protocol.js';
import type { EngineSnapshot, GameMode, ItemCode } from './types.js';
import { Rng } from './rng.js';

/**
 * A complete match that runs entirely inside the browser: one human on slot 1,
 * AI bots filling the remaining numbered slots. It drives the exact same
 * `GameEngine` the server uses (60 Hz ticks, 7-bag, SRS, garbage, items), so
 * the game is fully playable when hosted statically on GitHub Pages with no
 * WebSocket server at all.
 *
 * Attack routing, item targets, teams and practice isolation live here so the
 * client only has to render snapshots and forward effects.
 */

const BOT_NAMES = ['네오', '루나', '제트', '코코', '버디'];
export const BOT_ITEM_DELAY_MS = 6000;
export const PRACTICE_RESTART_MS = 1200;

export interface LocalPlayerConfig {
  name: string;
  bot?: boolean;
}

export interface LocalRoomOptions {
  mode: GameMode;
  teamMode: TeamMode;
  /** Slot 1 first. 1..6 entries; a single human plus bots is the normal case. */
  players: LocalPlayerConfig[];
  seed?: number;
}

export interface LocalPlayerView {
  id: string;
  name: string;
  slot: number;
  team: number;
  bot: boolean;
  practice: boolean;
  alive: boolean;
  engine: EngineSnapshot;
}

export interface LocalMatchResult {
  winnerSlots: number[];
  ranking: Array<{ id: string; name: string; slot: number; score: number; lines: number; alive: boolean }>;
}

export interface LocalPlayer {
  id: string;
  name: string;
  slot: number;
  team: number;
  bot: boolean;
  engine: GameEngine | null;
  ai: AiController | null;
  itemTimer: number;
}

function maxPlayersFor(teamMode: TeamMode, requested: number): number {
  if (teamMode === 'team2') return 4;
  if (teamMode === 'team3') return 6;
  return Math.min(6, Math.max(2, requested));
}

function teamFor(slotIndex: number, teamMode: TeamMode): number {
  if (teamMode === 'solo') return -1;
  return slotIndex % 2;
}

export class LocalRoomEngine {
  readonly mode: GameMode;
  readonly teamMode: TeamMode;
  readonly maxPlayers: number;
  readonly players: LocalPlayer[] = [];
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
    this.seed = options.seed ?? Math.floor(Math.random() * 0xffffff);
    this.rng = new Rng(this.seed ^ 0x9e3779b9);
    this.maxPlayers = maxPlayersFor(options.teamMode, options.players.length || 6);

    const names = options.players.slice(0, this.maxPlayers);
    names.forEach((config, index) => {
      this.players.push({
        id: `local-${index + 1}`,
        name: (config.name || (config.bot ? BOT_NAMES[index - 1] ?? `AI${index}` : '플레이어')).slice(0, 14),
        slot: index + 1,
        team: teamFor(index, this.teamMode),
        bot: !!config.bot,
        engine: null,
        ai: null,
        itemTimer: 0
      });
    });
    this.selfId = this.players[0]?.id ?? 'local-1';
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

    this.players.forEach((player, index) => {
      player.engine = new GameEngine({ mode: this.mode, seed: this.seed + (index + 1) * 7919 });
      player.ai = player.bot
        ? new AiController(player.engine, { thinkMs: 230, moveMs: 120, mistakeChance: 0.12 })
        : null;
      player.itemTimer = 0;
      player.engine.drain();
    });
  }

  /** Rebuilds every board for a rematch; the room layout is kept. */
  restart(seed?: number): void {
    this.start(seed ?? Math.floor(Math.random() * 0xffffff));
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
      if (this.players.length === 1 && this.self && !this.self.engine?.alive && !this.practiceEngine) {
        // Endless single-player board: restart practice automatically on KO.
        this.beginPractice();
      }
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
            points: event.points,
            tspin: !!event.tspin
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
          points: event.points,
          tspin: !!event.tspin
        });
        break;
      case 'garbage':
        this.effects.push({ t: 'garbage', playerId: player.id, lines: event.lines });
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
    const target = enemies[this.rng.int(enemies.length)];
    target.engine?.receiveGarbage(amount);
    this.effects.push({ t: 'attack', fromId: from.id, toId: target.id, amount });
  }

  private botItems(bot: LocalPlayer): void {
    if (this.mode !== 'item' || !bot.engine || bot.engine.items.length === 0) return;
    bot.itemTimer += 16;
    if (bot.itemTimer < BOT_ITEM_DELAY_MS) return;
    bot.itemTimer = 0;
    const code = bot.engine.items[0];
    if (ITEMS[code].kind !== 'negative') {
      bot.engine.discardItem(0);
      return;
    }
    const enemies = this.aliveEnemies(bot);
    if (enemies.length === 0) return;
    const target = enemies[this.rng.int(enemies.length)];
    this.applyOutgoingItem(bot, target);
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

  get self(): LocalPlayer | undefined {
    return this.players.find((p) => p.id === this.selfId);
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

    const target = this.players.find((p) => p.slot === targetSlot) ?? null;
    if (!target) return { ok: false, reason: '없는 슬롯입니다' };

    if (target.id === self.id) {
      const outcome = self.engine.useItem(0, true);
      if (!outcome.ok) return { ok: false, reason: outcome.message ?? '사용할 수 없습니다' };
      this.effects.push({ t: 'item', fromId: self.id, toId: null, code: outcome.code as ItemCode });
      return { ok: true };
    }

    if (!target.engine || !target.engine.alive) return { ok: false, reason: '대상이 이미 탈락했습니다' };
    if (!this.isEnemy(self, target)) return { ok: false, reason: '같은 팀에는 사용할 수 없습니다' };
    this.applyOutgoingItem(self, target);
    return { ok: true };
  }

  discard(): void {
    const engine = this.practiceEngine ?? this.self?.engine ?? null;
    engine?.discardItem(0);
  }

  /* ------------------------------------------------------------------ *
   * input
   * ------------------------------------------------------------------ */

  input(action: InputAction): void {
    const engine = this.practiceEngine ?? this.self?.engine ?? null;
    if (!engine || !engine.alive) return;
    this.applyAction(engine, action);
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
      case 'hold':
        engine.holdPiece();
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
        slot: player.slot,
        team: player.team,
        bot: player.bot,
        practice,
        alive: practice ? true : engine.alive,
        engine: engine.snapshot()
      });
    }
    return views;
  }

  /** Local room state for the room screen (reuses the server room shape). */
  roomState(name: string): RoomState {
    const players: RoomPlayer[] = this.players.map((player, index) => ({
      id: player.id,
      name: player.name,
      team: player.team,
      ready: player.bot || index === 0,
      isHost: index === 0,
      isBot: player.bot,
      connected: true
    }));
    return {
      id: 'local',
      name,
      mode: this.mode,
      teamMode: this.teamMode,
      maxPlayers: this.maxPlayers,
      playerCount: players.length,
      status: this.status,
      hostId: this.selfId,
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
