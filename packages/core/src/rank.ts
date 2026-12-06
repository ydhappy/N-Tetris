/**
 * Netmarble-style company rank ladder (직장 직급).
 *
 * A player starts as a trainee (수습사원) and climbs to chairman (회장) by
 * earning RP (승점). Rank is derived from RP alone, so a loss that drops the
 * player below a threshold demotes them automatically.
 */

export const RANKS = [
  '수습사원',
  '사원',
  '주임',
  '대리',
  '과장',
  '차장',
  '부장',
  '이사',
  '상무',
  '전무',
  '부사장',
  '사장',
  '회장'
] as const;

export type RankName = (typeof RANKS)[number];

/** RP needed to enter each rank. Same length as RANKS. */
export const RANK_THRESHOLDS: readonly number[] = [
  0, 120, 300, 560, 900, 1320, 1840, 2480, 3240, 4120, 5120, 6240, 8000
];

export const MAX_RP = 9999;

export interface RankState {
  rp: number;
  wins: number;
  losses: number;
  draws: number;
  lines: number;
  games: number;
}

export function createRankState(): RankState {
  return { rp: 0, wins: 0, losses: 0, draws: 0, lines: 0, games: 0 };
}

export function clampRp(rp: number): number {
  if (!Number.isFinite(rp)) return 0;
  return Math.max(0, Math.min(MAX_RP, Math.round(rp)));
}

export function rankIndexForRp(rp: number): number {
  const value = clampRp(rp);
  let index = 0;
  for (let i = 0; i < RANK_THRESHOLDS.length; i++) {
    if (value >= RANK_THRESHOLDS[i]) index = i;
  }
  return index;
}

export function rankForRp(rp: number): RankName {
  return RANKS[rankIndexForRp(rp)];
}

export interface RankProgress {
  index: number;
  name: RankName;
  nextName: RankName | null;
  /** RP at the start of the current rank. */
  floor: number;
  /** RP needed for the next rank, or null at the top. */
  ceiling: number | null;
  into: number;
  span: number;
  /** 0..1 progress inside the current rank. */
  ratio: number;
  rp: number;
}

export function rankProgress(rp: number): RankProgress {
  const value = clampRp(rp);
  const index = rankIndexForRp(value);
  const floor = RANK_THRESHOLDS[index];
  const ceiling = index + 1 < RANK_THRESHOLDS.length ? RANK_THRESHOLDS[index + 1] : null;
  const span = ceiling === null ? 1 : Math.max(1, ceiling - floor);
  const into = value - floor;
  return {
    index,
    name: RANKS[index],
    nextName: index + 1 < RANKS.length ? RANKS[index + 1] : null,
    floor,
    ceiling,
    into,
    span,
    ratio: ceiling === null ? 1 : Math.max(0, Math.min(1, into / span)),
    rp: value
  };
}

export interface MatchOutcome {
  won: boolean;
  /** Lines cleared during the match (reward for active play). */
  lines?: number;
  /** Final placement, 1 = winner (optional bonus). */
  placement?: number;
  /** Number of participants (optional, used for the placement bonus). */
  players?: number;
}

/** RP change for one match. Wins earn, losses cost, and lines add a bonus. */
export function rpForMatch(outcome: MatchOutcome): number {
  const lines = Math.max(0, Math.floor(outcome.lines ?? 0));
  if (!outcome.won) {
    return -Math.min(16, 12 + Math.floor(lines / 20));
  }
  let delta = 22 + Math.min(16, Math.floor(lines / 4) * 2);
  if (outcome.placement === 1) delta += 8;
  const players = outcome.players ?? 0;
  if (players >= 4) delta += 4;
  return delta;
}

export interface RankUpdate {
  state: RankState;
  rp: number;
  delta: number;
  beforeIndex: number;
  afterIndex: number;
  before: RankName;
  after: RankName;
  promoted: boolean;
  demoted: boolean;
}

export function applyMatchResult(state: RankState, outcome: MatchOutcome): RankUpdate {
  const safe = sanitizeRankState(state);
  const beforeIndex = rankIndexForRp(safe.rp);
  const delta = rpForMatch(outcome);
  const rp = clampRp(safe.rp + delta);
  const afterIndex = rankIndexForRp(rp);

  const next: RankState = {
    rp,
    wins: safe.wins + (outcome.won ? 1 : 0),
    losses: safe.losses + (outcome.won ? 0 : 1),
    draws: safe.draws,
    lines: safe.lines + Math.max(0, Math.floor(outcome.lines ?? 0)),
    games: safe.games + 1
  };

  return {
    state: next,
    rp,
    delta,
    beforeIndex,
    afterIndex,
    before: RANKS[beforeIndex],
    after: RANKS[afterIndex],
    promoted: afterIndex > beforeIndex,
    demoted: afterIndex < beforeIndex
  };
}

function safeInt(value: unknown, fallback = 0, max = 100_000_000): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(max, Math.floor(num)));
}

/** Accepts anything (corrupted storage included) and returns a usable state. */
export function sanitizeRankState(raw: unknown): RankState {
  const base = createRankState();
  if (!raw || typeof raw !== 'object') return base;
  const data = raw as Record<string, unknown>;
  return {
    rp: clampRp(typeof data.rp === 'number' ? data.rp : Number(data.rp)),
    wins: safeInt(data.wins),
    losses: safeInt(data.losses),
    draws: safeInt(data.draws),
    lines: safeInt(data.lines),
    games: safeInt(data.games)
  };
}
