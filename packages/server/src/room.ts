import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  AiController,
  DEFAULT_AVATAR_ID,
  GameEngine,
  aiOptionsFor,
  aiPersonaForName,
  aiTierForRank,
  clampAiTier,
  isAiPersona,
  isAvatarId,
  isOpponentItem,
  pickAiIdentity,
  pickBotRank,
  type AiPersona,
  type AvatarId,
  type ChannelKind,
  type EffectEvent,
  type GameMode,
  type InputAction,
  type ItemCode,
  type PlayerSnapshot,
  type RoomInfo,
  type RoomPlayer,
  type RoomState,
  type RoomStatus,
  type ServerMessage,
  type TeamMode
} from '@ntetris/core';

export const TICK_MS = 1000 / 60;
export const SNAPSHOT_EVERY = 3; // 20 snapshots per second

export interface PlayerState {
  id: string;
  name: string;
  avatarId: AvatarId;
  /** Stable room slot 1..maxPlayers. */
  slot: number;
  team: number;
  ready: boolean;
  isHost: boolean;
  isBot: boolean;
  /** Company rank 0..12; for a bot it also decides its AI tier. */
  rankIndex: number;
  /** AI difficulty 1..7 (bots only). */
  aiTier: number;
  /** AI play style (bots only). */
  persona: AiPersona;
  connected: boolean;
  practice: boolean;
  ko: boolean;
  target: string | null;
  engine: GameEngine | null;
  ai: AiController | null;
  socket: WebSocket | null;
  itemTimer: number;
}

export interface CreateRoomOptions {
  name: string;
  mode: GameMode;
  teamMode: TeamMode;
  channel?: ChannelKind;
  maxPlayers: number;
  fillWithBots: boolean;
  /** A lobby room the AI world runs and restarts by itself. */
  aiManaged?: boolean;
  /** Tick length in ms (AI rooms run slower than human rooms). */
  tickMs?: number;
  /** Delay before an AI room opens its next match, ms. */
  autoRestartMs?: number;
}

function send(socket: WebSocket | null, message: ServerMessage): void {
  if (!socket) return;
  if (socket.readyState !== 1) return;
  try {
    socket.send(JSON.stringify(message));
  } catch {
    /* socket closed between checks */
  }
}

function maxPlayersFor(teamMode: TeamMode, requested: number): number {
  if (teamMode === 'team2') return 4;
  if (teamMode === 'team3') return 6;
  return Math.min(6, Math.max(2, requested || 6));
}

export class Room {
  readonly id: string;
  readonly createdAt = Date.now();

  name: string;
  mode: GameMode;
  teamMode: TeamMode;
  channel: ChannelKind;
  maxPlayers: number;
  fillWithBots: boolean;
  status: RoomStatus = 'waiting';
  hostId: string;
  seed = 0;

  /** True while the lobby AI world owns this room (no human seated). */
  aiManaged: boolean;
  /** Tick length in ms. */
  readonly tickMs: number;
  /** When > 0 an AI room restarts itself after the result, ms. */
  autoRestartMs: number;
  /** Called once per finished match with the final table. */
  onMatchEnd: ((room: Room, ranking: Array<{ id: string; name: string; score: number }>, winnerIds: string[]) => void) | null = null;

  players = new Map<string, PlayerState>();

  private timer: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private tick = 0;
  private onEmpty: (room: Room) => void;
  /** Notified when a finished room goes back to waiting (lobby refresh). */
  onWaiting: ((room: Room) => void) | null = null;

  constructor(options: CreateRoomOptions, onEmpty: (room: Room) => void) {
    this.id = randomUUID().slice(0, 8);
    this.name = options.name;
    this.mode = options.mode;
    this.teamMode = options.teamMode;
    this.channel = options.channel ?? 'free';
    this.maxPlayers = maxPlayersFor(options.teamMode, options.maxPlayers);
    this.fillWithBots = options.fillWithBots;
    this.aiManaged = !!options.aiManaged;
    this.tickMs = options.tickMs ?? TICK_MS;
    this.autoRestartMs = options.autoRestartMs ?? 0;
    this.hostId = '';
    this.onEmpty = onEmpty;
  }

  /* ---------------------------------------------------------------- *
   * membership
   * ---------------------------------------------------------------- */

  private nextTeam(): number {
    if (this.teamMode === 'solo') return -1;
    const counts = [0, 0];
    for (const p of this.players.values()) {
      if (p.team >= 0) counts[p.team]++;
    }
    return counts[0] <= counts[1] ? 0 : 1;
  }

  private nextFreeSlot(): number {
    const used = new Set([...this.players.values()].map((p) => p.slot));
    for (let slot = 1; slot <= this.maxPlayers; slot++) {
      if (!used.has(slot)) return slot;
    }
    return -1;
  }

  addPlayer(
    name: string,
    socket: WebSocket | null,
    isBot = false,
    id?: string,
    rankIndex = 0,
    avatarId?: AvatarId
  ): PlayerState | null {
    if (this.players.size >= this.maxPlayers) return null;
    if (this.status !== 'waiting') return null;
    const slot = this.nextFreeSlot();
    if (slot < 0) return null;

    const identity = isBot
      ? pickAiIdentity([...this.players.values()].map((p) => p.name), slot)
      : { name: '플레이어', avatarId: DEFAULT_AVATAR_ID };

    const player: PlayerState = {
      id: id ?? (isBot ? `bot-${randomUUID().slice(0, 6)}` : randomUUID().slice(0, 8)),
      name: name.slice(0, 14) || (isBot ? identity.name : '플레이어'),
      avatarId: isAvatarId(avatarId) ? avatarId : identity.avatarId,
      slot,
      team: this.nextTeam(),
      ready: isBot,
      isHost: false,
      isBot,
      rankIndex: Math.max(0, Math.min(12, Math.floor(rankIndex) || 0)),
      aiTier: isBot ? clampAiTier(aiTierForRank(rankIndex)) : 0,
      persona: isBot ? aiPersonaForName(name) : 'stable',
      connected: true,
      practice: false,
      ko: false,
      target: null,
      engine: null,
      ai: null,
      socket,
      itemTimer: 0
    };

    if (!this.hostId) {
      this.hostId = player.id;
      player.isHost = true;
    }

    this.players.set(player.id, player);
    return player;
  }

  /**
   * Seats one AI bot on behalf of the lobby AI world (no human host yet). The
   * room keeps its last seat open so a player can still walk in.
   */
  addAiBot(
    name: string,
    rankIndex: number,
    profile: { tier?: number; persona?: AiPersona } = {},
    avatarId?: AvatarId
  ): PlayerState | null {
    if (this.status !== 'waiting') return null;
    if (this.players.size >= this.maxPlayers) return null;
    const bot = this.addPlayer(name, null, true, undefined, rankIndex, avatarId);
    if (!bot) return null;
    bot.aiTier = clampAiTier(profile.tier ?? aiTierForRank(bot.rankIndex), bot.rankIndex);
    if (isAiPersona(profile.persona)) bot.persona = profile.persona;
    return bot;
  }

  /** Hands the host badge to one player (AI room taken over by a human). */
  setHost(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player) return;
    for (const other of this.players.values()) other.isHost = false;
    player.isHost = true;
    this.hostId = player.id;
  }

  /** AI 운영 관리: changes a seated bot's difficulty/persona mid-flight. */
  setBotProfile(name: string, profile: { tier?: number; persona?: AiPersona }): void {
    for (const player of this.players.values()) {
      if (!player.isBot || player.name !== name) continue;
      if (profile.tier !== undefined) player.aiTier = clampAiTier(profile.tier, player.aiTier);
      if (isAiPersona(profile.persona)) player.persona = profile.persona;
      if (player.engine) player.ai = new AiController(player.engine, aiOptionsFor(player.aiTier, player.persona));
    }
  }

  /** Stops the AI world from restarting this room (a human just joined). */
  releaseToHumans(): void {
    this.aiManaged = false;
    this.autoRestartMs = 0;
    this.clearRestart();
    if (this.status === 'playing') this.returnToWaiting();
  }

  addBots(count: number): void {
    let i = 0;
    while (i < count && this.players.size < this.maxPlayers) {
      const identity = pickAiIdentity([...this.players.values()].map((p) => p.name), this.players.size + i);
      const rank = pickBotRank([...this.players.values()].map((p) => p.rankIndex), this.players.size + i);
      if (this.addPlayer(identity.name, null, true, undefined, rank, identity.avatarId)) i++;
      else break;
    }
  }

  /** Host-only: put a bot in a specific slot (or the first free one). */
  addBot(
    requesterId: string,
    slot: number | undefined,
    rankIndex?: number,
    profile: { tier?: number; persona?: AiPersona } = {}
  ): { ok: boolean; reason?: string } {
    if (requesterId !== this.hostId) return { ok: false, reason: '방장만 AI를 관리할 수 있습니다' };
    if (this.status !== 'waiting') return { ok: false, reason: '대기 중에만 AI를 관리할 수 있습니다' };
    const target = typeof slot === 'number' ? slot : this.nextFreeSlot();
    if (!Number.isFinite(target) || target < 1 || target > this.maxPlayers) {
      return { ok: false, reason: '빈 자리가 없습니다' };
    }
    if ([...this.players.values()].some((p) => p.slot === target)) {
      return { ok: false, reason: '이미 사용 중인 자리입니다' };
    }
    const identity = pickAiIdentity([...this.players.values()].map((p) => p.name), target);
    const rank =
      typeof rankIndex === 'number'
        ? rankIndex
        : pickBotRank([...this.players.values()].map((p) => p.rankIndex), target);
    const bot = this.addPlayer(identity.name, null, true, undefined, rank, identity.avatarId);
    if (!bot) return { ok: false, reason: 'AI를 추가할 수 없습니다' };
    bot.aiTier = clampAiTier(profile.tier ?? aiTierForRank(rank), rank);
    if (isAiPersona(profile.persona)) bot.persona = profile.persona;
    // addPlayer picks the lowest free slot; force the requested one if needed.
    if (bot.slot !== target) {
      bot.slot = target;
      bot.team = this.teamMode === 'solo' ? -1 : (target - 1) % 2;
    }
    return { ok: true };
  }

  removeBot(requesterId: string, slot: number): { ok: boolean; reason?: string } {
    if (requesterId !== this.hostId) return { ok: false, reason: '방장만 AI를 관리할 수 있습니다' };
    if (this.status !== 'waiting') return { ok: false, reason: '대기 중에만 AI를 관리할 수 있습니다' };
    const bot = [...this.players.values()].find((p) => p.slot === slot);
    if (!bot) return { ok: false, reason: '빈 자리입니다' };
    if (!bot.isBot) return { ok: false, reason: '사람 플레이어는 내보낼 수 없습니다' };
    this.players.delete(bot.id);
    return { ok: true };
  }

  removePlayer(id: string): void {
    const player = this.players.get(id);
    if (!player) return;
    this.players.delete(id);

    if (this.status === 'playing') {
      // Their board disappears; the match continues for everyone else.
      this.checkFinished();
    }

    if (this.hostId === id) {
      const next = [...this.players.values()].find((p) => !p.isBot);
      this.hostId = next ? next.id : this.players.keys().next().value ?? '';
      if (next) next.isHost = true;
    }

    // A room survives until its last HUMAN leaves: bots alone do not keep it
    // alive, so a match that ends while everyone left is cleaned up here.
    if ([...this.players.values()].every((p) => p.isBot)) {
      this.stop();
      this.onEmpty(this);
    }
  }

  setReady(id: string, ready: boolean): void {
    const player = this.players.get(id);
    if (!player || this.status !== 'waiting') return;
    player.ready = ready;
  }

  setTarget(id: string, targetId: string | null): void {
    const player = this.players.get(id);
    if (!player) return;
    if (targetId && !this.players.has(targetId)) return;
    player.target = targetId;
  }

  /* ---------------------------------------------------------------- *
   * lifecycle
   * ---------------------------------------------------------------- */

  canStart(): { ok: boolean; reason?: string } {
    if (this.status !== 'waiting') return { ok: false, reason: '이미 진행 중인 방입니다' };
    const humans = [...this.players.values()].filter((p) => !p.isBot);
    if (humans.length === 0) {
      // The lobby AI world runs bot-only matches; a human room always needs
      // at least one person seated.
      if (!this.aiManaged) return { ok: false, reason: '플레이어가 없습니다' };
      if (this.players.size < 2) return { ok: false, reason: 'AI가 2명 이상이어야 시작할 수 있습니다' };
    } else if (!humans.every((p) => p.ready)) {
      return { ok: false, reason: '모든 플레이어가 준비해야 합니다' };
    }

    if (this.teamMode === 'team2' || this.teamMode === 'team3') {
      const size = this.teamMode === 'team2' ? 2 : 3;
      const total = this.players.size;
      if (total !== size * 2) {
        return { ok: false, reason: `팀전은 ${size}:${size} 인원(총 ${size * 2}명)이 맞아야 시작할 수 있습니다` };
      }
      const counts = [0, 0];
      for (const p of this.players.values()) counts[p.team]++;
      if (counts[0] !== counts[1]) {
        return { ok: false, reason: '팀 인원이 맞지 않습니다' };
      }
    } else if (this.players.size < 2) {
      return { ok: false, reason: '개인전은 2명 이상이어야 시작할 수 있습니다' };
    }
    return { ok: true };
  }

  start(): { ok: boolean; reason?: string } {
    if (this.status !== 'waiting') return { ok: false, reason: '이미 진행 중인 방입니다' };

    // Classic Netmarble: the host presses 게임시작 and the match begins for
    // every player in the room, so a guest who did not press 준비 never
    // blocks the start.
    for (const p of this.players.values()) p.ready = true;

    // Fill the empty numbered slots with AI first, so a lone host can start a
    // 6-player solo room (or a 2:2 / 3:3 team room) exactly like Netmarble.
    // Fill empty numbered slots with AI only for a lone host; otherwise the
    // host's AI roster (add/remove/difficulty) is respected as-is.
    if (this.fillWithBots && this.players.size < 2) {
      this.addBots(this.maxPlayers - this.players.size);
    }

    const check = this.canStart();
    if (!check.ok) return check;

    if (this.teamMode !== 'solo' && this.players.size % 2 !== 0) {
      return { ok: false, reason: '팀전은 인원이 짝수여야 합니다' };
    }

    this.seed = Math.floor(Math.random() * 0xffffff);
    this.status = 'playing';
    this.tick = 0;

    for (const p of this.players.values()) {
      p.ko = false;
      p.practice = false;
      p.engine = new GameEngine({ mode: this.mode, seed: this.seed + p.slot * 7919 });
      p.ai = p.isBot ? new AiController(p.engine, aiOptionsFor(p.aiTier, p.persona)) : null;
      p.target = null;
    }

    for (const p of this.players.values()) {
      if (p.socket) send(p.socket, { t: 'start', room: this.toState(), seed: this.seed });
    }

    this.broadcastSnapshot();
    this.timer = setInterval(() => this.loop(), this.tickMs);
    return { ok: true };
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.clearRestart();
  }

  private clearRestart(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }

  /** Opens the next AI match after the announced pause. */
  private scheduleRestart(): void {
    if (!this.aiManaged || this.autoRestartMs <= 0) return;
    this.clearRestart();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.aiManaged || this.status !== 'waiting' || this.players.size < 2) return;
      this.start();
    }, this.autoRestartMs);
  }

  /* ---------------------------------------------------------------- *
   * game loop
   * ---------------------------------------------------------------- */

  private loop(): void {
    if (this.status !== 'playing') return;
    this.tick++;
    const effects: EffectEvent[] = [];

    for (const p of this.players.values()) {
      if (!p.engine || !p.engine.alive) continue;
      if (p.ai) p.ai.update(this.tickMs);
      p.engine.tick(this.tickMs);
      for (const event of p.engine.drain()) {
        switch (event.type) {
          case 'clear':
            effects.push({
              t: 'clear',
              playerId: p.id,
              lines: event.lines,
              label: event.label,
              points: event.points,
              bonus: event.bonus,
              streak: event.streak
            });
            break;
          case 'garbage':
            effects.push({ t: 'garbage', playerId: p.id, lines: event.lines });
            break;
          case 'itemGain':
            effects.push({ t: 'itemGain', playerId: p.id, code: event.code });
            break;
          case 'attack':
            this.routeAttack(p, event.amount, effects);
            break;
          case 'gameOver':
            p.ko = true;
            effects.push({ t: 'ko', playerId: p.id });
            break;
          default:
            break;
        }
      }

      if (p.isBot) this.botItems(p, effects);
    }

    if (this.tick % SNAPSHOT_EVERY === 0) this.broadcastSnapshot();
    if (effects.length > 0) this.broadcast({ t: 'effects', events: effects });
    this.checkFinished();
  }

  private isEnemy(a: PlayerState, b: PlayerState): boolean {
    if (a.id === b.id) return false;
    if (this.teamMode === 'solo') return true;
    return a.team !== b.team;
  }

  private aliveEnemies(p: PlayerState): PlayerState[] {
    return [...this.players.values()].filter(
      (o) => o.engine !== null && o.engine.alive && !o.practice && this.isEnemy(p, o)
    );
  }

  /** The player a hit is delivered to: chosen target first, else a fallback. */
  private resolveTarget(p: PlayerState): PlayerState | null {
    const chosen = p.target ? this.players.get(p.target) : null;
    if (chosen && chosen.engine && chosen.engine.alive && !chosen.practice && this.isEnemy(p, chosen)) {
      return chosen;
    }
    const enemies = this.aliveEnemies(p);
    if (enemies.length === 0) return null;
    return enemies[Math.floor(Math.random() * enemies.length)];
  }

  private routeAttack(from: PlayerState, amount: number, effects: EffectEvent[]): void {
    if (amount <= 0) return;
    const target = this.resolveTarget(from);
    if (!target || !target.engine) return;
    target.engine.receiveGarbage(amount);
    effects.push({ t: 'attack', fromId: from.id, toId: target.id, amount });
  }

  private botItems(bot: PlayerState, effects: EffectEvent[]): void {
    if (!bot.engine || this.mode !== 'item') return;
    if (bot.engine.items.length === 0) return;
    bot.itemTimer += this.tickMs;
    if (bot.itemTimer < 6000) return;
    bot.itemTimer = 0;

    const code = bot.engine.items[0];
    if (isOpponentItem(code)) {
      const target = this.resolveTarget(bot);
      if (!target) return;
      this.applyOutgoingItem(bot, target, effects);
      return;
    }
    // Buff / cleanse items go on the bot's own board (no discard exists).
    bot.engine.useItem(0, true);
  }

  private applyOutgoingItem(from: PlayerState, to: PlayerState, effects: EffectEvent[]): void {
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
    effects.push({ t: 'item', fromId: from.id, toId: to.id, code });
  }

  /** Handles a `useItem` message: leftmost slot, explicit target player. */
  handleUseItem(playerId: string, targetId: string | null): { ok: boolean; reason?: string } {
    const player = this.players.get(playerId);
    if (!player || !player.engine) return { ok: false, reason: '게임이 진행 중이 아닙니다' };
    if (this.status !== 'playing') return { ok: false, reason: '게임이 진행 중이 아닙니다' };
    if (!player.engine.alive || player.practice) return { ok: false, reason: '관전 중에는 사용할 수 없습니다' };
    if (this.mode !== 'item') return { ok: false, reason: '아이템전에서만 사용할 수 있습니다' };
    if (player.engine.items.length === 0) return { ok: false, reason: '아이템이 없습니다' };

    const target = targetId && targetId !== player.id ? this.players.get(targetId) : null;
    const effects: EffectEvent[] = [];

    if (!target) {
      const outcome = player.engine.useItem(0, true);
      if (!outcome.ok) return { ok: false, reason: outcome.message ?? '사용할 수 없습니다' };
      effects.push({ t: 'item', fromId: player.id, toId: null, code: outcome.code as ItemCode });
      this.broadcast({ t: 'effects', events: effects });
      return { ok: true };
    }

    if (!target.engine || !target.engine.alive) return { ok: false, reason: '대상이 이미 탈락했습니다' };
    if (!this.isEnemy(player, target)) return { ok: false, reason: '같은 팀에는 사용할 수 없습니다' };

    this.applyOutgoingItem(player, target, effects);
    this.broadcast({ t: 'effects', events: effects });
    return { ok: true };
  }

  handleInput(playerId: string, action: InputAction): void {
    const player = this.players.get(playerId);
    const engine = player?.engine;
    if (!engine || !engine.alive || this.status !== 'playing') return;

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
    // Input driven locks/clears are reported on the next tick via drain().
  }

  /* ---------------------------------------------------------------- *
   * finishing & snapshots
   * ---------------------------------------------------------------- */

  private checkFinished(): void {
    const alive = [...this.players.values()].filter((p) => p.engine && p.engine.alive);
    if (this.players.size === 0) return;

    let finished = false;
    if (this.teamMode === 'solo') {
      finished = alive.length <= 1;
    } else {
      const teams = new Set(alive.map((p) => p.team));
      finished = alive.length === 0 || teams.size <= 1;
    }
    if (!finished) return;

    this.status = 'finished';
    this.stop();

    const ranking = [...this.players.values()]
      .map((p) => ({
        id: p.id,
        name: p.name,
        score: p.engine?.score ?? 0,
        lines: p.engine?.lines ?? 0,
        maxCombo: p.engine?.maxCombo ?? 0
      }))
      .sort((a, b) => b.score - a.score);

    const winningTeams = new Set(alive.map((p) => p.team));
    const winnerIds =
      this.teamMode === 'solo'
        ? alive.slice(0, 1).map((p) => p.id)
        : [...this.players.values()].filter((p) => winningTeams.has(p.team)).map((p) => p.id);

    this.broadcast({ t: 'finished', winnerIds, ranking });
    this.onMatchEnd?.(this, ranking, winnerIds);

    // The room stays alive after the match: boards are cleared, the roster is
    // kept and everyone lands back in the room screen ready for a rematch.
    this.returnToWaiting();
    this.broadcast({ t: 'room', room: this.toState() });
    this.onWaiting?.(this);
    // An AI room starts its next match on its own.
    this.scheduleRestart();
  }

  /** Clears match state, keeps the roster, room becomes joinable again. */
  returnToWaiting(): void {
    this.stop();
    this.status = 'waiting';
    this.seed = 0;
    this.tick = 0;
    for (const p of this.players.values()) {
      p.engine = null;
      p.ai = null;
      p.practice = false;
      p.ko = false;
      p.target = null;
      p.itemTimer = 0;
      p.ready = p.isBot;
    }
  }

  /** True when at least one human socket is in the room. */
  private hasAudience(): boolean {
    for (const p of this.players.values()) {
      if (!p.isBot && p.socket) return true;
    }
    return false;
  }

  private broadcastSnapshot(): void {
    // An AI-only room has nobody to send to: skip the serialisation work.
    if (!this.hasAudience()) return;
    const players: PlayerSnapshot[] = [];
    for (const p of this.players.values()) {
      if (!p.engine) continue;
      players.push({
        id: p.id,
        name: p.name,
        avatarId: p.avatarId,
        slot: p.slot,
        team: p.team,
        target: p.target,
        bot: p.isBot,
        rankIndex: p.rankIndex,
        connected: p.connected,
        engine: p.engine.snapshot()
      });
    }

    this.broadcast({ t: 'snapshot', tick: this.tick, players });
  }

  broadcast(message: ServerMessage): void {
    if (!this.hasAudience()) return;
    const payload = JSON.stringify(message);
    for (const p of this.players.values()) {
      if (!p.socket) continue;
      try {
        p.socket.send(payload);
      } catch {
        /* ignore dead sockets */
      }
    }
  }

  toInfo(): RoomInfo {
    return {
      id: this.id,
      name: this.name,
      mode: this.mode,
      teamMode: this.teamMode,
      channel: this.channel,
      maxPlayers: this.maxPlayers,
      playerCount: this.players.size,
      status: this.status,
      aiRoom: this.aiManaged || undefined
    };
  }

  toState(): RoomState {
    const players: RoomPlayer[] = [...this.players.values()]
      .sort((a, b) => a.slot - b.slot)
      .map((p) => ({
        id: p.id,
        name: p.name,
        avatarId: p.avatarId,
        slot: p.slot,
        team: p.team,
        ready: p.ready,
        isHost: p.isHost,
        isBot: p.isBot,
        rankIndex: p.rankIndex,
        botRank: p.isBot ? p.rankIndex : null,
        aiTier: p.isBot ? p.aiTier : null,
        persona: p.isBot ? p.persona : null,
        connected: p.connected
      }));
    return { ...this.toInfo(), hostId: this.hostId, players };
  }

  sendTo(playerId: string, message: ServerMessage): void {
    const p = this.players.get(playerId);
    if (p) send(p.socket, message);
  }
}
