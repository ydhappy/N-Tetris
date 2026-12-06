import * as B from './board.js';
import type { GameEngine } from './engine.js';
import type { ActivePiece, Board, PieceType, Rotation } from './types.js';
import { COLS, HIDDEN_ROWS, ROWS } from './types.js';

export interface AiOptions {
  /** Pause before the first move of a piece, ms. */
  thinkMs?: number;
  /** Delay between two single actions, ms. */
  moveMs?: number;
  /** Chance to pick the second best placement (looks more human). */
  mistakeChance?: number;
}

/** The three AI difficulties the room host can pick. */
export type AiLevel = 'easy' | 'normal' | 'hard';

export const AI_LEVELS: readonly AiLevel[] = ['easy', 'normal', 'hard'] as const;

export const AI_LEVEL_LABELS: Record<AiLevel, string> = {
  easy: '초급',
  normal: '중급',
  hard: '고수'
};

/** Slower, sloppier bots for 초급; fast, precise bots for 고수. */
const AI_LEVEL_OPTIONS: Record<AiLevel, Required<AiOptions>> = {
  easy: { thinkMs: 380, moveMs: 170, mistakeChance: 0.32 },
  normal: { thinkMs: 230, moveMs: 120, mistakeChance: 0.12 },
  hard: { thinkMs: 140, moveMs: 70, mistakeChance: 0.02 }
};

export function isAiLevel(value: unknown): value is AiLevel {
  return value === 'easy' || value === 'normal' || value === 'hard';
}

export function aiOptionsFor(level: AiLevel | null | undefined): Required<AiOptions> {
  return AI_LEVEL_OPTIONS[isAiLevel(level) ? level : 'normal'];
}

export interface Placement {
  rot: Rotation;
  x: number;
  score: number;
}

/**
 * Heuristic placement search: every rotation x every column, simulated on a
 * copy of the board. Weights follow the classic El-Tetris evaluation with a
 * slightly higher reward for line clears so the bot keeps up pressure.
 */
export function rankPlacements(board: Board, type: PieceType, limit = 6): Placement[] {
  const results: Placement[] = [];
  const maxRot = type === 'O' ? 1 : 4;

  for (let rot = 0; rot < maxRot; rot++) {
    for (let x = -2; x < COLS; x++) {
      if (B.collides(board, type, rot as Rotation, x, HIDDEN_ROWS)) continue;

      const y = B.dropY(board, type, rot as Rotation, x, HIDDEN_ROWS);
      const cells = B.pieceCells(type, rot as Rotation, x, y);

      const nb = B.cloneBoard(board);
      let ok = true;
      for (const cell of cells) {
        if (cell.y < 0 || cell.y >= ROWS || cell.x < 0 || cell.x >= COLS) {
          ok = false;
          break;
        }
        nb[cell.y][cell.x] = { c: type, item: null };
      }
      if (!ok) continue;

      let cleared = 0;
      for (let ry = 0; ry < ROWS; ry++) {
        let full = true;
        for (let rx = 0; rx < COLS; rx++) {
          if (!nb[ry][rx]) {
            full = false;
            break;
          }
        }
        if (full) cleared++;
      }

      const m = B.boardMetrics(nb);
      const score =
        cleared * 1.05 -
        m.aggregateHeight * 0.51 -
        m.holes * 0.6 -
        m.bumpiness * 0.18 -
        m.maxHeight * 0.12;

      results.push({ rot: rot as Rotation, x, score });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

export function bestPlacement(
  board: Board,
  type: PieceType,
  mistakeChance = 0
): Placement | null {
  const ranked = rankPlacements(board, type, 6);
  if (ranked.length === 0) return null;
  if (ranked.length > 1 && Math.random() < mistakeChance) {
    return ranked[Math.min(1, ranked.length - 1)];
  }
  return ranked[0];
}

/**
 * Drives an engine like a human would: rotate, shift, then hard drop, with a
 * think delay per piece and a fixed cadence between actions.
 */
export class AiController {
  private target: Placement | null = null;
  private watched: ActivePiece | null = null;
  private timer = 0;

  private readonly thinkMs: number;
  private readonly moveMs: number;
  private readonly mistakeChance: number;

  constructor(private engine: GameEngine, options: AiOptions = {}) {
    this.thinkMs = options.thinkMs ?? 240;
    this.moveMs = options.moveMs ?? 130;
    this.mistakeChance = options.mistakeChance ?? 0.1;
  }

  update(dt: number): void {
    const engine = this.engine;
    if (!engine.alive || !engine.active) return;

    if (engine.active !== this.watched) {
      this.watched = engine.active;
      this.target = bestPlacement(engine.board, engine.active.type, this.mistakeChance);
      this.timer = -(this.thinkMs * (0.75 + Math.random() * 0.7));
      return;
    }

    this.timer += dt;
    if (this.timer < this.moveMs) return;
    this.timer = 0;

    const piece = engine.active;
    const target = this.target;
    if (!target) {
      engine.hardDrop();
      return;
    }

    if (piece.rot !== target.rot) {
      const cw = (target.rot - piece.rot + 4) % 4;
      const turned = cw <= 2 ? engine.rotate(1) || engine.rotate(-1) : engine.rotate(-1) || engine.rotate(1);
      if (!turned) engine.hardDrop();
      return;
    }

    if (piece.x !== target.x) {
      const dir: -1 | 1 = piece.x < target.x ? 1 : -1;
      if (!engine.move(dir)) engine.hardDrop();
      return;
    }

    engine.hardDrop();
  }
}
