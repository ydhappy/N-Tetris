import * as B from './board.js';
import { comboBonus, comboScores, evaluateClear } from './scoring.js';
import { cancelGarbage } from './garbage.js';
import { applyBoardItem, ITEMS, ITEM_CODES } from './items.js';
import { detectTSpin } from './tspin.js';
import { BagRandomizer, Rng } from './rng.js';
import { kicksFor, SHAPES } from './pieces.js';
import type {
  ActivePiece,
  Board,
  EngineEvent,
  EngineSnapshot,
  GameMode,
  ItemCode,
  PieceType,
  Rotation,
  TSpinResult
} from './types.js';
import {
  COLS,
  HIDDEN_ROWS,
  LOCK_DELAY_MS,
  MAX_ITEMS,
  MAX_LOCK_RESETS,
  ROWS
} from './types.js';

export interface EngineOptions {
  mode: GameMode;
  seed?: number;
}

export interface ItemOutcome {
  ok: boolean;
  code?: ItemCode;
  message?: string;
  /** Effect that has to be applied to another player by the host. */
  outgoing?: { code: ItemCode };
}

const GRAVITY_TABLE = [
  0.8, 0.72, 0.63, 0.55, 0.47, 0.38, 0.3, 0.22, 0.13, 0.1, 0.083, 0.083, 0.083, 0.067, 0.067,
  0.067, 0.05, 0.05, 0.05, 0.033
];

/**
 * Deterministic, side-effect free Tetris engine.
 *
 * The engine owns no timers and no rendering: callers feed it `tick(dt)` and
 * discrete input intents. Every state change is reported through `drain()`
 * so a server can route attacks/items and a client can play effects.
 */
export class GameEngine {
  readonly mode: GameMode;

  board: Board;
  active: ActivePiece | null = null;
  hold: PieceType | null = null;
  canHold = true;
  queue: PieceType[] = [];

  score = 0;
  lines = 0;
  level = 1;
  combo = 0;
  b2b = false;
  pendingGarbage = 0;
  items: ItemCode[] = [];
  alive = true;
  tickCount = 0;

  private rng: Rng;
  private bag: BagRandomizer;
  private gravityAcc = 0;
  private lockAcc = 0;
  private lockResets = 0;
  /** Lowest row the current piece has reached. Reaching a new low row refreshes
   * the lock-reset budget (standard guideline move-reset rule). */
  private lowestY = 0;
  private lastRot = false;
  private lastKick = -1;
  private pendingEvents: EngineEvent[] = [];

  constructor(options: EngineOptions) {
    this.mode = options.mode;
    this.rng = new Rng(options.seed ?? Date.now());
    this.bag = new BagRandomizer(this.rng);
    this.board = B.createBoard();
    this.reset(options.seed ?? 1);
  }

  reset(seed?: number): void {
    if (typeof seed === 'number') {
      this.rng = new Rng(seed);
      this.bag = new BagRandomizer(this.rng);
    }
    this.board = B.createBoard();
    this.active = null;
    this.hold = null;
    this.canHold = true;
    this.queue = [];
    this.score = 0;
    this.lines = 0;
    this.level = 1;
    this.combo = 0;
    this.b2b = false;
    this.pendingGarbage = 0;
    this.items = [];
    this.alive = true;
    this.tickCount = 0;
    this.gravityAcc = 0;
    this.lockAcc = 0;
    this.lockResets = 0;
    this.lowestY = 0;
    this.lastRot = false;
    this.lastKick = -1;
    this.pendingEvents = [];
    this.refillQueue();
    this.spawn();
  }

  /* ------------------------------------------------------------------ *
   * queue / spawn
   * ------------------------------------------------------------------ */

  private refillQueue(): void {
    while (this.queue.length < 7) this.queue.push(this.bag.next());
  }

  private makePiece(type: PieceType): ActivePiece {
    let minY = 9;
    for (const cell of SHAPES[type][0]) if (cell.y < minY) minY = cell.y;
    return { type, rot: 0, x: 3, y: HIDDEN_ROWS - minY };
  }

  private spawn(): void {
    this.refillQueue();
    const type = this.queue.shift() as PieceType;
    this.refillQueue();
    this.active = this.makePiece(type);
    this.gravityAcc = 0;
    this.lockAcc = 0;
    this.lockResets = 0;
    this.lowestY = this.active.y;
    this.lastRot = false;
    this.lastKick = -1;
    this.emit({ type: 'spawn', piece: type });

    if (B.collides(this.board, this.active.type, this.active.rot, this.active.x, this.active.y)) {
      this.die();
    }
  }

  private die(): void {
    if (!this.alive) return;
    this.alive = false;
    this.active = null;
    this.emit({ type: 'gameOver' });
  }

  /* ------------------------------------------------------------------ *
   * events
   * ------------------------------------------------------------------ */

  private emit(event: EngineEvent): void {
    this.pendingEvents.push(event);
  }

  /** Returns and clears all events accumulated since the last drain. */
  drain(): EngineEvent[] {
    const events = this.pendingEvents;
    this.pendingEvents = [];
    return events;
  }

  /* ------------------------------------------------------------------ *
   * timing
   * ------------------------------------------------------------------ */

  gravitySeconds(): number {
    return GRAVITY_TABLE[Math.min(this.level - 1, GRAVITY_TABLE.length - 1)] ?? 0.8;
  }

  tick(dt: number): void {
    if (!this.alive || !this.active) return;
    this.tickCount++;

    const interval = this.gravitySeconds() * 1000;
    this.gravityAcc += dt;
    let guard = 0;
    while (this.gravityAcc >= interval && guard++ < 24) {
      this.gravityAcc -= interval;
      if (!this.stepDown()) break;
    }

    if (this.active && this.isGrounded()) {
      this.lockAcc += dt;
      if (this.lockAcc >= LOCK_DELAY_MS) this.lock();
    } else {
      this.lockAcc = 0;
    }
  }

  /* ------------------------------------------------------------------ *
   * input intents
   * ------------------------------------------------------------------ */

  isGrounded(): boolean {
    if (!this.active) return false;
    return B.collides(this.board, this.active.type, this.active.rot, this.active.x, this.active.y + 1);
  }

  private resetLockOnAction(): void {
    if (this.isGrounded() && this.lockResets < MAX_LOCK_RESETS) {
      this.lockAcc = 0;
      this.lockResets++;
    }
  }

  /** Number of lock-delay resets already spent on the current piece. */
  get lockResetCount(): number {
    return this.lockResets;
  }

  move(dir: -1 | 1): boolean {
    if (!this.alive || !this.active) return false;
    const p = this.active;
    if (B.collides(this.board, p.type, p.rot, p.x + dir, p.y)) return false;
    p.x += dir;
    this.lastRot = false;
    this.resetLockOnAction();
    this.emit({ type: 'move' });
    return true;
  }

  stepDown(): boolean {
    if (!this.alive || !this.active) return false;
    const p = this.active;
    if (B.collides(this.board, p.type, p.rot, p.x, p.y + 1)) return false;
    p.y += 1;
    // Gravity is not a player action: a T-spin stays valid after the piece
    // falls into place, so `lastRot` is deliberately not cleared here.
    this.gravityAcc = 0;
    if (p.y > this.lowestY) {
      this.lowestY = p.y;
      // A new lowest row restores the full 15-reset budget.
      this.lockResets = 0;
    }
    return true;
  }

  /** Player initiated soft drop: one cell plus one point. */
  softDrop(): boolean {
    if (!this.stepDown()) return false;
    this.score += 1;
    return true;
  }

  rotate(dir: 1 | -1): boolean {
    if (!this.alive || !this.active) return false;
    const p = this.active;
    if (p.type === 'O') return false;
    const from = p.rot;
    const to = ((from + (dir > 0 ? 1 : 3)) % 4) as Rotation;
    const kicks = kicksFor(p.type, from, to);

    for (let i = 0; i < kicks.length; i++) {
      const nx = p.x + kicks[i].x;
      const ny = p.y + kicks[i].y;
      if (!B.collides(this.board, p.type, to, nx, ny)) {
        p.rot = to;
        p.x = nx;
        p.y = ny;
        this.lastRot = true;
        this.lastKick = i;
        this.resetLockOnAction();
        this.emit({ type: 'rotate', kick: i });
        return true;
      }
    }
    return false;
  }

  hardDrop(): void {
    if (!this.alive || !this.active) return;
    const p = this.active;
    const target = B.dropY(this.board, p.type, p.rot, p.x, p.y);
    this.score += (target - p.y) * 2;
    p.y = target;
    this.lock();
  }

  holdPiece(): boolean {
    if (!this.alive || !this.active || !this.canHold) return false;
    const current = this.active.type;
    this.canHold = false;

    if (this.hold) {
      const next = this.hold;
      this.hold = current;
      this.active = this.makePiece(next);
      this.gravityAcc = 0;
      this.lockAcc = 0;
      this.lockResets = 0;
      this.lowestY = this.active.y;
      this.lastRot = false;
      this.lastKick = -1;
      if (B.collides(this.board, this.active.type, this.active.rot, this.active.x, this.active.y)) {
        this.die();
      }
    } else {
      this.hold = current;
      this.spawn();
      this.canHold = false;
    }
    return true;
  }

  /* ------------------------------------------------------------------ *
   * locking / scoring
   * ------------------------------------------------------------------ */

  private lock(): void {
    const p = this.active;
    if (!p || !this.alive) return;

    const tspin = detectTSpin(this.board, p, this.lastRot, this.lastKick);
    const cells = B.pieceCells(p.type, p.rot, p.x, p.y);
    let lockedAbove = true;

    for (const cell of cells) {
      if (cell.y >= 0 && cell.y < ROWS && cell.x >= 0 && cell.x < COLS) {
        this.board[cell.y][cell.x] = { c: p.type, item: null };
        if (cell.y >= HIDDEN_ROWS) lockedAbove = false;
      }
    }
    this.emit({ type: 'lock', piece: p.type });

    if (lockedAbove) {
      this.die();
      return;
    }

    const clear = B.clearFullRows(this.board);
    const cleared = clear.cleared;
    let attack = 0;

    if (cleared > 0) {
      this.combo++;
      const evaluation = evaluateClear(cleared, tspin, this.b2b);
      this.score += evaluation.points * this.level;
      this.score += comboScores(this.combo, this.level);
      this.lines += cleared;
      const nextLevel = 1 + Math.floor(this.lines / 10);
      if (nextLevel !== this.level) {
        this.level = nextLevel;
        this.emit({ type: 'levelUp', level: this.level });
      }
      this.b2b = evaluation.difficult;
      attack = evaluation.attack + comboBonus(this.combo);

      this.emit({
        type: 'clear',
        lines: cleared,
        label: evaluation.label,
        points: evaluation.points * this.level,
        attack,
        b2b: evaluation.difficult,
        combo: this.combo,
        tspin
      });

      for (const code of clear.itemCodes) {
        if (this.items.length >= MAX_ITEMS) break;
        this.items.push(code);
        this.emit({ type: 'itemGain', code });
      }
    } else {
      this.combo = 0;
      if (tspin) {
        this.score += 400 * this.level;
        this.emit({ type: 'tspinNoClear', points: 400 * this.level });
      }
    }

    if (attack > 0) {
      const { pending, outgoing } = cancelGarbage(this.pendingGarbage, attack);
      this.pendingGarbage = pending;
      if (outgoing > 0) this.emit({ type: 'attack', amount: outgoing });
    }

    if (this.pendingGarbage > 0) {
      const lines = this.pendingGarbage;
      this.pendingGarbage = 0;
      const res = B.insertGarbage(this.board, lines, this.rng);
      this.emit({ type: 'garbage', lines });
      if (res.overflow) {
        this.die();
        return;
      }
    }

    if (this.mode === 'item') this.maybeSpawnItemBlock();

    this.canHold = true;
    this.spawn();
  }

  private maybeSpawnItemBlock(): void {
    const cells: Array<{ y: number; x: number }> = [];
    for (let y = HIDDEN_ROWS + 4; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const cell = this.board[y][x];
        if (cell && !cell.item) cells.push({ y, x });
      }
    }
    if (cells.length === 0) return;
    if (this.rng.next() > 0.45) return;
    const spot = this.rng.pick(cells);
    const code = this.rng.pick(ITEM_CODES);
    const cell = this.board[spot.y][spot.x];
    if (cell) this.board[spot.y][spot.x] = { c: cell.c, item: code };
  }

  /* ------------------------------------------------------------------ *
   * garbage & items
   * ------------------------------------------------------------------ */

  receiveGarbage(lines: number): void {
    if (lines <= 0 || !this.alive) return;
    this.pendingGarbage += lines;
  }

  /** Applies an opponent's item to this player (the host calls this). */
  receiveItem(code: ItemCode): void {
    if (!this.alive) return;
    if (code === 'X') {
      this.items = [];
      return;
    }
    if (code === 'S') return; // handled by the host (board swap)

    const result = applyBoardItem(code, this.board, this.rng);
    this.fixActiveAfterBoardChange();
    if (result.overflow) {
      this.die();
      return;
    }
    if (B.isOverflowing(this.board)) this.die();
  }

  /**
   * After an item shifted the board underneath it, the active piece may end up
   * inside settled cells. Nudge it upward first (a full 4x4 bomb or a quake
   * often leaves a pocket), and only respawn it at the top when no position
   * nearby is free. The piece must never overlap locked blocks.
   */
  private fixActiveAfterBoardChange(): void {
    const p = this.active;
    if (!p) return;
    if (!B.collides(this.board, p.type, p.rot, p.x, p.y)) return;

    for (let y = p.y - 1; y >= 0; y--) {
      if (!B.collides(this.board, p.type, p.rot, p.x, y)) {
        p.y = y;
        this.gravityAcc = 0;
        this.lockAcc = 0;
        this.lockResets = 0;
        this.lowestY = y;
        return;
      }
    }

    // Last resort: a fresh piece at the spawn position. If that is blocked
    // too, the field is topped out.
    this.active = this.makePiece(p.type);
    this.gravityAcc = 0;
    this.lockAcc = 0;
    this.lockResets = 0;
    this.lowestY = this.active.y;
    if (B.collides(this.board, this.active.type, this.active.rot, this.active.x, this.active.y)) {
      this.die();
    }
  }

  /** True when the active piece sits on free cells (used by tests/UI). */
  hasValidActivePiece(): boolean {
    if (!this.active) return true;
    return !B.collides(this.board, this.active.type, this.active.rot, this.active.x, this.active.y);
  }

  /** Swaps this engine's board with another one (field swap item). */
  replaceBoard(board: Board): Board {
    const previous = this.board;
    this.board = board;
    this.fixActiveAfterBoardChange();
    if (B.isOverflowing(this.board)) this.die();
    return previous;
  }

  useItem(index: number, onSelf: boolean): ItemOutcome {
    if (this.mode !== 'item') return { ok: false, message: '아이템전에서만 사용할 수 있습니다' };
    if (!this.alive) return { ok: false };
    if (index < 0 || index >= this.items.length) return { ok: false, message: '아이템이 없습니다' };

    const code = this.items[index];
    if (onSelf && code === 'S') {
      return { ok: false, code, message: '스왑할 상대가 없습니다' };
    }

    this.items.splice(index, 1);

    if (!onSelf) {
      return { ok: true, code, message: `${ITEMS[code].name} 사용`, outgoing: { code } };
    }

    if (code === 'X') {
      const cleared = this.pendingGarbage;
      this.pendingGarbage = 0;
      return { ok: true, code, message: `대기 가비지 ${cleared}줄 정화` };
    }
    if (code === 'S') {
      return { ok: false, code, message: '스왑할 상대가 없습니다' };
    }

    const result = applyBoardItem(code, this.board, this.rng);
    this.fixActiveAfterBoardChange();
    if (result.overflow) {
      this.die();
      return { ok: true, code, message: result.message };
    }
    if (B.isOverflowing(this.board)) this.die();
    return { ok: true, code, message: result.message };
  }

  discardItem(index: number): boolean {
    if (index < 0 || index >= this.items.length) return false;
    this.items.splice(index, 1);
    return true;
  }

  /* ------------------------------------------------------------------ *
   * snapshots
   * ------------------------------------------------------------------ */

  /** Ghost drop position of the active piece. */
  ghostY(): number {
    if (!this.active) return 0;
    return B.dropY(this.board, this.active.type, this.active.rot, this.active.x, this.active.y);
  }

  snapshot(): EngineSnapshot {
    const encoded = B.encodeBoard(this.board);
    return {
      tick: this.tickCount,
      board: encoded.rows,
      boardItems: encoded.items,
      active: this.active ? { ...this.active } : null,
      ghost: this.ghostY(),
      hold: this.hold,
      canHold: this.canHold,
      queue: this.queue.slice(0, 5),
      score: this.score,
      lines: this.lines,
      level: this.level,
      combo: this.combo,
      b2b: this.b2b,
      pending: this.pendingGarbage,
      slots: this.items.slice(),
      alive: this.alive
    };
  }

  /** Full reset of the piece generator (used when a room restarts). */
  reseed(seed: number): void {
    this.rng = new Rng(seed);
    this.bag = new BagRandomizer(this.rng);
  }
}
