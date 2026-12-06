import {
  AiController,
  GameEngine,
  ITEMS,
  type GameMode,
  type ItemCode,
  type PieceType
} from '@ntetris/core';
import type { PlayerView } from './types';

export interface LocalEffect {
  type: 'clear' | 'attack' | 'garbage' | 'ko' | 'item';
  fromId?: string;
  toId?: string;
  playerId?: string;
  lines?: number;
  label?: string;
  amount?: number;
  code?: ItemCode;
  tspin?: boolean;
}

interface LocalPlayer {
  id: string;
  name: string;
  slot: number;
  bot: boolean;
  practice: boolean;
  engine: GameEngine;
  ai: AiController | null;
  itemTimer: number;
}

/**
 * A fully local match (solo practice, or the practice board shown after a KO).
 * Attacks and items are routed with the same rules the server uses.
 */
export class LocalMatch {
  readonly players: LocalPlayer[] = [];
  readonly mode: GameMode;
  selfId = '';
  onEffect: (effect: LocalEffect) => void = () => {};
  onFinished: (winnerId: string | null) => void = () => {};
  finished = false;

  constructor(options: {
    mode: GameMode;
    names: string[];
    botFlags: boolean[];
    seed?: number;
    practice?: boolean;
  }) {
    this.mode = options.mode;
    const seed = options.seed ?? Date.now() & 0xffffff;
    options.names.forEach((name, index) => {
      const engine = new GameEngine({ mode: options.mode, seed: seed + index * 7919 });
      const bot = options.botFlags[index];
      const id = `local-${index}`;
      this.players.push({
        id,
        name,
        slot: index + 1,
        bot,
        practice: !!options.practice,
        engine,
        ai: bot ? new AiController(engine, { thinkMs: 220, moveMs: 120, mistakeChance: 0.12 }) : null,
        itemTimer: 0
      });
      if (index === 0) this.selfId = id;
    });
  }

  get self(): LocalPlayer {
    return this.players[0];
  }

  input(action: { type: string; dir?: number }): void {
    const engine = this.self.engine;
    if (!engine.alive) return;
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
    this.flush(this.self);
  }

  useItemOnSlot(slot: number): { ok: boolean; reason?: string } {
    if (this.mode !== 'item') return { ok: false, reason: '아이템전에서만 사용할 수 있습니다' };
    const target = this.players.find((p) => p.slot === slot);
    if (!target) return { ok: false, reason: '없는 슬롯입니다' };
    const self = this.self;
    if (!self.engine.alive) return { ok: false, reason: '연습 중에는 사용할 수 없습니다' };
    if (self.engine.items.length === 0) return { ok: false, reason: '아이템이 없습니다' };

    if (target === self) {
      const outcome = self.engine.useItem(0, true);
      if (!outcome.ok) return { ok: false, reason: outcome.message };
      this.onEffect({ type: 'item', fromId: self.id, toId: self.id, code: outcome.code as ItemCode });
      return { ok: true };
    }

    if (!target.engine.alive) return { ok: false, reason: '대상이 이미 탈락했습니다' };
    const outcome = self.engine.useItem(0, false);
    if (!outcome.ok || !outcome.outgoing) return { ok: false, reason: outcome.message };
    const code = outcome.outgoing.code;
    if (code === 'S') {
      const myBoard = self.engine.replaceBoard(target.engine.board);
      target.engine.replaceBoard(myBoard);
    } else {
      target.engine.receiveItem(code);
    }
    this.onEffect({ type: 'item', fromId: self.id, toId: target.id, code });
    return { ok: true };
  }

  discard(): void {
    this.self.engine.discardItem(0);
  }

  update(dt: number): void {
    for (const player of this.players) {
      if (!player.engine.alive) continue;
      player.ai?.update(dt);
      player.engine.tick(dt);
      this.flush(player);
      if (player.bot) this.botItem(player);
    }
    this.checkFinished();
  }

  private botItem(player: LocalPlayer): void {
    if (this.mode !== 'item' || player.engine.items.length === 0) return;
    player.itemTimer += 16;
    if (player.itemTimer < 6000) return;
    player.itemTimer = 0;
    const code = player.engine.items[0];
    if (ITEMS[code].kind !== 'negative') {
      player.engine.discardItem(0);
      return;
    }
    const enemies = this.players.filter((p) => p !== player && p.engine.alive);
    if (enemies.length === 0) return;
    const target = enemies[Math.floor(Math.random() * enemies.length)];
    const outcome = player.engine.useItem(0, false);
    if (outcome.ok && outcome.outgoing) {
      target.engine.receiveItem(outcome.outgoing.code);
      this.onEffect({ type: 'item', fromId: player.id, toId: target.id, code: outcome.outgoing.code });
    }
  }

  private flush(player: LocalPlayer): void {
    for (const event of player.engine.drain()) {
      switch (event.type) {
        case 'clear':
          this.onEffect({
            type: 'clear',
            playerId: player.id,
            lines: event.lines,
            label: event.label,
            tspin: !!event.tspin
          });
          break;
        case 'garbage':
          this.onEffect({ type: 'garbage', playerId: player.id, lines: event.lines });
          break;
        case 'attack': {
          const enemies = this.players.filter((p) => p !== player && p.engine.alive && !p.practice);
          if (enemies.length === 0) break;
          const target = enemies[Math.floor(Math.random() * enemies.length)];
          target.engine.receiveGarbage(event.amount);
          this.onEffect({ type: 'attack', fromId: player.id, toId: target.id, amount: event.amount });
          break;
        }
        case 'gameOver':
          this.onEffect({ type: 'ko', playerId: player.id });
          break;
        default:
          break;
      }
    }
  }

  private checkFinished(): void {
    if (this.finished) return;
    const alive = this.players.filter((p) => p.engine.alive);
    if (alive.length <= 1) {
      this.finished = true;
      this.onFinished(alive.length === 1 ? alive[0].id : null);
    }
  }

  views(): PlayerView[] {
    return this.players.map((player) => {
      const snap = player.engine.snapshot();
      return {
        id: player.id,
        name: player.name,
        slot: player.slot,
        team: -1,
        board: snap.board,
        boardItems: snap.boardItems,
        active: snap.active,
        ghost: snap.ghost,
        pending: snap.pending,
        alive: snap.alive,
        practice: player.practice,
        bot: player.bot,
        score: snap.score,
        lines: snap.lines,
        level: snap.level,
        combo: snap.combo,
        b2b: snap.b2b,
        hold: snap.hold as PieceType | null,
        queue: snap.queue,
        slots: snap.slots,
        connected: true
      };
    });
  }
}
