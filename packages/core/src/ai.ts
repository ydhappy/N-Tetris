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

/**
 * Seven AI strength tiers.
 *
 * The room no longer exposes a difficulty selector: every AI bot wears a
 * company rank (직급) from the 13-step ladder, and that rank decides which of
 * these seven tiers drives it. Two neighbouring ranks share a tier.
 */
export interface AiTier {
  /** 1 (weakest) .. 7 (strongest). */
  tier: number;
  label: string;
  thinkMs: number;
  moveMs: number;
  mistakeChance: number;
}

export const AI_TIERS: readonly AiTier[] = [
  { tier: 1, label: '수습', thinkMs: 560, moveMs: 240, mistakeChance: 0.46 },
  { tier: 2, label: '사원', thinkMs: 460, moveMs: 195, mistakeChance: 0.34 },
  { tier: 3, label: '주임', thinkMs: 370, moveMs: 155, mistakeChance: 0.24 },
  { tier: 4, label: '대리', thinkMs: 290, moveMs: 120, mistakeChance: 0.15 },
  { tier: 5, label: '과장', thinkMs: 220, moveMs: 92, mistakeChance: 0.08 },
  { tier: 6, label: '부장', thinkMs: 165, moveMs: 70, mistakeChance: 0.03 },
  { tier: 7, label: '임원', thinkMs: 115, moveMs: 52, mistakeChance: 0 }
] as const;

export const AI_TIER_COUNT = AI_TIERS.length;

/**
 * Company rank index (0 = 수습사원 .. 12 = 회장) -> AI tier (1..7).
 * 수습사원 alone is tier 1; 회장 and the two vice-president ranks share the
 * strongest tier.
 */
export const RANK_TIER_MAP: readonly number[] = [1, 2, 2, 3, 4, 4, 5, 6, 6, 7, 7, 7, 7];

export function aiTierForRank(rankIndex: number): number {
  const index = Math.max(0, Math.min(RANK_TIER_MAP.length - 1, Math.floor(rankIndex) || 0));
  return RANK_TIER_MAP[index] ?? 1;
}

export function aiTierInfo(tier: number): AiTier {
  const index = Math.max(0, Math.min(AI_TIERS.length - 1, Math.floor(tier) - 1));
  return AI_TIERS[index] as AiTier;
}

export function aiOptionsForTier(tier: number): Required<AiOptions> {
  const info = aiTierInfo(tier);
  return { thinkMs: info.thinkMs, moveMs: info.moveMs, mistakeChance: info.mistakeChance };
}

/** Difficulty of a bot whose company rank is `rankIndex`. */
export function aiOptionsForRank(rankIndex: number): Required<AiOptions> {
  return aiOptionsForTier(aiTierForRank(rankIndex));
}

/** Tier label shown next to a bot's rank, e.g. `대리 · AI 4단계`. */
export function aiTierLabel(rankIndex: number): string {
  const info = aiTierInfo(aiTierForRank(rankIndex));
  return `AI ${info.tier}단계`;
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

export function bestPlacement(board: Board, type: PieceType, mistakeChance = 0): Placement | null {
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
