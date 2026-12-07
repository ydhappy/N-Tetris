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
  /** Play style that reshapes the heuristic weights and the tempo. */
  persona?: AiPersona;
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

/** Clamps any value into the 1..7 tier ladder (non numbers fall back to 1). */
export function clampAiTier(value: unknown, fallback = 1): number {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) return Math.max(1, Math.min(AI_TIER_COUNT, Math.floor(fallback)));
  return Math.max(1, Math.min(AI_TIER_COUNT, number));
}

/**
 * AI play style (AI 특화). Every AI character keeps one of these for life, and
 * the 운영 관리 panel can change it: the persona reshapes both the placement
 * heuristic and the tempo, so two bots of the same tier feel different.
 */
export type AiPersona = 'attacker' | 'combo' | 'stable' | 'speed';

export const AI_PERSONAS: readonly AiPersona[] = ['attacker', 'combo', 'stable', 'speed'] as const;

export const AI_PERSONA_LABELS: Record<AiPersona, string> = {
  attacker: '공격형',
  combo: '콤보형',
  stable: '안정형',
  speed: '스피드형'
};

export const AI_PERSONA_ICONS: Record<AiPersona, string> = {
  attacker: '⚔️',
  combo: '🔗',
  stable: '🛡️',
  speed: '⚡'
};

export const AI_PERSONA_BLURBS: Record<AiPersona, string> = {
  attacker: '테트리스로 크게 터뜨려 공격을 몰아칩니다',
  combo: '한두 줄을 자주 지워 콤보를 이어 갑니다',
  stable: '구멍과 높이를 가장 엄격하게 관리합니다',
  speed: '빠르게 내려 압박하지만 실수가 조금 많습니다'
};

export function isAiPersona(value: unknown): value is AiPersona {
  return typeof value === 'string' && (AI_PERSONAS as readonly string[]).includes(value);
}

/** Heuristic weights used to rank one placement. */
export interface AiWeights {
  /** Reward per cleared line. */
  clear: number;
  /** Extra reward when the placement clears four lines (테트리스). */
  tetris: number;
  aggregateHeight: number;
  holes: number;
  bumpiness: number;
  maxHeight: number;
}

export interface AiPersonaProfile {
  persona: AiPersona;
  label: string;
  icon: string;
  blurb: string;
  weights: AiWeights;
  /** Multiplier on the tier's think delay (below 1 = faster). */
  thinkScale: number;
  /** Multiplier on the tier's action cadence (below 1 = faster). */
  moveScale: number;
  /** Multiplier on the tier's mistake chance (above 1 = sloppier). */
  mistakeScale: number;
  /** 0..1 chance to aim the next attack at the strongest living enemy. */
  focus: number;
}

/** Classic El-Tetris weights — the 안정형 baseline and the old default. */
export const DEFAULT_AI_WEIGHTS: AiWeights = {
  clear: 1.05,
  tetris: 0,
  aggregateHeight: 0.51,
  holes: 0.6,
  bumpiness: 0.18,
  maxHeight: 0.12
};

export const AI_PERSONA_PROFILES: Record<AiPersona, AiPersonaProfile> = {
  attacker: {
    persona: 'attacker',
    label: AI_PERSONA_LABELS.attacker,
    icon: AI_PERSONA_ICONS.attacker,
    blurb: AI_PERSONA_BLURBS.attacker,
    weights: { clear: 1.45, tetris: 0.6, aggregateHeight: 0.34, holes: 0.5, bumpiness: 0.1, maxHeight: 0.08 },
    thinkScale: 1.05,
    moveScale: 1,
    mistakeScale: 1.2,
    focus: 0.9
  },
  combo: {
    persona: 'combo',
    label: AI_PERSONA_LABELS.combo,
    icon: AI_PERSONA_ICONS.combo,
    blurb: AI_PERSONA_BLURBS.combo,
    weights: { clear: 1.3, tetris: 0.1, aggregateHeight: 0.46, holes: 0.58, bumpiness: 0.14, maxHeight: 0.18 },
    thinkScale: 1,
    moveScale: 0.92,
    mistakeScale: 1.1,
    focus: 0.5
  },
  stable: {
    persona: 'stable',
    label: AI_PERSONA_LABELS.stable,
    icon: AI_PERSONA_ICONS.stable,
    blurb: AI_PERSONA_BLURBS.stable,
    weights: DEFAULT_AI_WEIGHTS,
    thinkScale: 1,
    moveScale: 1,
    mistakeScale: 1,
    focus: 0.35
  },
  speed: {
    persona: 'speed',
    label: AI_PERSONA_LABELS.speed,
    icon: AI_PERSONA_ICONS.speed,
    blurb: AI_PERSONA_BLURBS.speed,
    weights: { clear: 1.2, tetris: 0.15, aggregateHeight: 0.44, holes: 0.56, bumpiness: 0.1, maxHeight: 0.2 },
    thinkScale: 0.45,
    moveScale: 0.5,
    mistakeScale: 1.6,
    focus: 0.6
  }
};

export function aiPersonaProfile(persona: AiPersona | string | undefined): AiPersonaProfile {
  return AI_PERSONA_PROFILES[isAiPersona(persona) ? persona : 'stable'];
}

function personaHash(name: string): number {
  let hash = 2166136261;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  // Avalanche the last few bits: short Hangul nicknames only differ in a few
  // code points, so the raw FNV hash would otherwise cluster modulo 4/13.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0;
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** Stable persona of an AI character (the same nickname always plays alike). */
export function aiPersonaForName(name: string): AiPersona {
  const key = name.trim();
  if (!key) return 'stable';
  return AI_PERSONAS[personaHash(key) % AI_PERSONAS.length] as AiPersona;
}

/** Stable company rank (0..12) of an AI character. */
export function aiRankForName(name: string): number {
  const key = name.trim();
  if (!key) return 0;
  return personaHash(`${key}:rank`) % 13;
}

/** Tier + persona → concrete think/move/mistake numbers. */
export function aiOptionsFor(tier: number, persona: AiPersona = 'stable'): Required<AiOptions> {
  const info = aiTierInfo(clampAiTier(tier));
  const profile = aiPersonaProfile(persona);
  return {
    thinkMs: Math.max(45, Math.round(info.thinkMs * profile.thinkScale)),
    moveMs: Math.max(20, Math.round(info.moveMs * profile.moveScale)),
    mistakeChance: Math.min(0.6, info.mistakeChance * profile.mistakeScale),
    persona: profile.persona
  };
}

export function aiOptionsForTier(tier: number, persona: AiPersona = 'stable'): Required<AiOptions> {
  return aiOptionsFor(tier, persona);
}

/** Difficulty of a bot whose company rank is `rankIndex`. */
export function aiOptionsForRank(rankIndex: number, persona: AiPersona = 'stable'): Required<AiOptions> {
  return aiOptionsFor(aiTierForRank(rankIndex), persona);
}

/** Tier label shown next to a bot's rank, e.g. `대리 · AI 4단계`. */
export function aiTierLabel(rankIndex: number, tier?: number): string {
  const info = aiTierInfo(typeof tier === 'number' ? clampAiTier(tier) : aiTierForRank(rankIndex));
  return `AI ${info.tier}단계`;
}

export interface Placement {
  rot: Rotation;
  x: number;
  score: number;
}

/**
 * One placement's heuristic value. Exported so the persona weights can be
 * unit-tested and tuned without simulating boards.
 */
export function scorePlacement(cleared: number, metrics: B.BoardMetrics, weights: AiWeights = DEFAULT_AI_WEIGHTS): number {
  const tetrisBonus = cleared >= 4 ? weights.tetris : 0;
  return (
    cleared * weights.clear +
    tetrisBonus -
    metrics.aggregateHeight * weights.aggregateHeight -
    metrics.holes * weights.holes -
    metrics.bumpiness * weights.bumpiness -
    metrics.maxHeight * weights.maxHeight
  );
}

/**
 * Heuristic placement search: every rotation x every column, simulated on a
 * copy of the board. Weights follow the classic El-Tetris evaluation with a
 * slightly higher reward for line clears so the bot keeps up pressure, then
 * the AI persona shifts them (공격형/콤보형/안정형/스피드형).
 */
export function rankPlacements(
  board: Board,
  type: PieceType,
  limit = 6,
  weights: AiWeights = DEFAULT_AI_WEIGHTS
): Placement[] {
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
      const score = scorePlacement(cleared, m, weights);

      results.push({ rot: rot as Rotation, x, score });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

export function bestPlacement(
  board: Board,
  type: PieceType,
  mistakeChance = 0,
  weights: AiWeights = DEFAULT_AI_WEIGHTS
): Placement | null {
  const ranked = rankPlacements(board, type, 6, weights);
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

  readonly persona: AiPersona;
  private readonly thinkMs: number;
  private readonly moveMs: number;
  private readonly mistakeChance: number;
  private readonly weights: AiWeights;

  constructor(private engine: GameEngine, options: AiOptions = {}) {
    const profile = aiPersonaProfile(options.persona);
    this.persona = profile.persona;
    this.weights = profile.weights;
    this.thinkMs = options.thinkMs ?? 240;
    this.moveMs = options.moveMs ?? 130;
    this.mistakeChance = options.mistakeChance ?? 0.1;
  }

  update(dt: number): void {
    const engine = this.engine;
    if (!engine.alive || !engine.active) return;

    if (engine.active !== this.watched) {
      this.watched = engine.active;
      this.target = bestPlacement(engine.board, engine.active.type, this.mistakeChance, this.weights);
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
