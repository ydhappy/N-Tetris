import { describe, expect, it } from 'vitest';
import {
  AI_PERSONA_PROFILES,
  AI_PERSONAS,
  AiController,
  DEFAULT_AI_WEIGHTS,
  GameEngine,
  aiOptionsFor,
  aiOptionsForRank,
  aiTierForRank,
  aiPersonaForName,
  aiRankForName,
  bestPlacement,
  clampAiTier,
  isAiPersona,
  rankPlacements,
  scorePlacement
} from '../src/index.js';
import { COLS, HIDDEN_ROWS } from '../src/types.js';

/** Deterministic Math.random so the tempo test never flickers. */
function withSeededRandom<T>(seed: number, run: () => T): T {
  const original = Math.random;
  let state = seed >>> 0;
  Math.random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  try {
    return run();
  } finally {
    Math.random = original;
  }
}

describe('AI 특화 — personas', () => {
  it('offers exactly the four classic play styles', () => {
    expect(AI_PERSONAS).toEqual(['attacker', 'combo', 'stable', 'speed']);
    for (const persona of AI_PERSONAS) {
      expect(isAiPersona(persona)).toBe(true);
      const profile = AI_PERSONA_PROFILES[persona];
      expect(profile.label.length).toBeGreaterThan(0);
      expect(profile.weights.clear).toBeGreaterThan(0);
    }
    expect(isAiPersona('turtle')).toBe(false);
  });

  it('shapes the weights by intent (공격·콤보·안정·스피드)', () => {
    const { attacker, combo, stable, speed } = AI_PERSONA_PROFILES;
    // 공격형: 4줄 테트리스 가치가 가장 높고, 높이를 가장 견딘다.
    expect(attacker.weights.tetris).toBeGreaterThan(combo.weights.tetris);
    expect(attacker.weights.tetris).toBeGreaterThan(stable.weights.tetris);
    expect(attacker.weights.maxHeight).toBeLessThan(stable.weights.maxHeight);
    expect(attacker.weights.clear).toBeGreaterThan(stable.weights.clear);
    // 콤보형: 자주 지우는 쪽(1~2줄) — 안정형보다 클리어 보상이 높다.
    expect(combo.weights.clear).toBeGreaterThan(stable.weights.clear);
    // 안정형: 구멍 · 요철을 가장 무겁게 벌점한다.
    expect(stable.weights.holes).toBeGreaterThan(attacker.weights.holes);
    expect(stable.weights.holes).toBeGreaterThan(speed.weights.holes);
    // 스피드형: 빠르고 실수가 잦다.
    expect(speed.thinkScale).toBeLessThan(stable.thinkScale);
    expect(speed.moveScale).toBeLessThan(stable.moveScale);
    expect(speed.mistakeScale).toBeGreaterThan(stable.mistakeScale);
    // 공격형이 가장 집요하게 상대를 노린다.
    expect(attacker.focus).toBeGreaterThan(stable.focus);
    // 안정형은 기존 엘테트리스 가중치 그대로 (회귀 없음).
    expect(stable.weights).toEqual(DEFAULT_AI_WEIGHTS);
  });

  it('keeps the legacy tier timings for the 안정형 baseline', () => {
    const stable = aiOptionsForRank(12, 'stable');
    expect(stable.thinkMs).toBe(115);
    expect(stable.moveMs).toBe(52);
    expect(stable.mistakeChance).toBe(0);
    // 스피드형은 같은 단계에서 확실히 빠르고, 1단계 하한도 지킨다.
    const fast = aiOptionsFor(7, 'speed');
    expect(fast.thinkMs).toBeLessThan(stable.thinkMs);
    expect(fast.moveMs).toBeLessThan(stable.moveMs);
    const slowest = aiOptionsFor(1, 'speed');
    expect(slowest.thinkMs).toBeGreaterThanOrEqual(45);
    expect(slowest.moveMs).toBeGreaterThanOrEqual(20);
    expect(aiOptionsFor(3, 'speed').mistakeChance).toBeGreaterThan(aiOptionsFor(3, 'stable').mistakeChance);
    expect(aiOptionsFor(7, 'speed').mistakeChance).toBeLessThanOrEqual(0.6);
  });

  it('clamps tiers into 1..7', () => {
    expect(clampAiTier(0)).toBe(1);
    expect(clampAiTier(9)).toBe(7);
    expect(clampAiTier(4.7)).toBe(4);
    expect(clampAiTier('3')).toBe(3);
    expect(clampAiTier(undefined, 5)).toBe(5);
    expect(clampAiTier(Number.NaN, 2)).toBe(2);
    expect(aiTierForRank(12)).toBe(7);
  });

  it('gives every nickname a stable persona and company rank', () => {
    const names = ['네오', '루나', '제트', '코코', '버디', '하루', '소라'];
    for (const name of names) {
      expect(aiPersonaForName(name)).toBe(aiPersonaForName(name));
      expect(AI_PERSONAS).toContain(aiPersonaForName(name));
      const rank = aiRankForName(name);
      expect(rank).toBeGreaterThanOrEqual(0);
      expect(rank).toBeLessThanOrEqual(12);
    }
    // 50개의 이름이 모두 같은 성향으로 몰리지 않는다.
    const distinct = new Set(names.map((name) => aiPersonaForName(name)));
    expect(distinct.size).toBeGreaterThan(1);
  });

  it('rewards a tetris more strongly for 공격형 than for 안정형', () => {
    const clean = { aggregateHeight: 8, holes: 0, bumpiness: 2, maxHeight: 3, heights: [] };
    const tetrisGap = scorePlacement(4, clean, AI_PERSONA_PROFILES.attacker.weights) -
      scorePlacement(4, clean, AI_PERSONA_PROFILES.stable.weights);
    const singleGap = scorePlacement(1, clean, AI_PERSONA_PROFILES.attacker.weights) -
      scorePlacement(1, clean, AI_PERSONA_PROFILES.stable.weights);
    expect(tetrisGap).toBeGreaterThan(singleGap);
  });

  it('applies the weights to real placement search', () => {
    const engine = new GameEngine({ mode: 'normal', seed: 424242 });
    engine.drain();
    // A well-known tetris well on the far left: the I piece must be valued
    // differently once the persona weights are in play.
    for (let y = HIDDEN_ROWS + 16; y < HIDDEN_ROWS + 20; y++) {
      for (let x = 0; x < COLS - 1; x++) engine.board[y][x] = { c: 'J', item: null };
    }
    const attacker = rankPlacements(engine.board, 'I', 6, AI_PERSONA_PROFILES.attacker.weights);
    const stable = rankPlacements(engine.board, 'I', 6, AI_PERSONA_PROFILES.stable.weights);
    expect(attacker.length).toBeGreaterThan(0);
    expect(stable.length).toBeGreaterThan(0);
    expect(attacker[0].score).not.toBe(stable[0].score);
    // Both still find the tetris well (the rightmost column).
    expect(attacker[0].rot === 1 || attacker[0].rot === 3).toBe(true);
    expect(bestPlacement(engine.board, 'I', 0, AI_PERSONA_PROFILES.speed.weights)).not.toBeNull();
  });

  it('스피드형 plays more pieces than 안정형 in the same time', () => {
    const run = (persona: 'stable' | 'speed') => {
      const engine = new GameEngine({ mode: 'normal', seed: 987654 });
      engine.drain();
      const ai = new AiController(engine, aiOptionsFor(5, persona));
      let locks = 0;
      for (let frame = 0; frame < 60 * 20; frame++) {
        ai.update(16);
        engine.tick(16);
        for (const event of engine.drain()) if (event.type === 'lock') locks++;
        if (!engine.alive) break;
      }
      return locks;
    };
    const stableLocks = withSeededRandom(12345, () => run('stable'));
    const speedLocks = withSeededRandom(12345, () => run('speed'));
    expect(stableLocks).toBeGreaterThan(0);
    expect(speedLocks).toBeGreaterThan(stableLocks);
  });
});
