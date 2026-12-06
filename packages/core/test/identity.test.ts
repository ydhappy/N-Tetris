import { describe, expect, it } from 'vitest';
import {
  AI_NICKNAMES,
  AVATAR_IDS,
  DEFAULT_AVATAR_ID,
  aiIdentityAt,
  defaultProfile,
  generateNickname,
  isAiNickname,
  isAvatarId,
  pickAiIdentity,
  sanitizeProfile,
  validateNickname
} from '../src/index.js';

describe('AI nickname pool', () => {
  it('holds exactly 50 distinct Korean nicknames', () => {
    expect(AI_NICKNAMES).toHaveLength(50);
    expect(new Set(AI_NICKNAMES).size).toBe(50);
    for (const name of AI_NICKNAMES) {
      expect(name.length).toBeGreaterThanOrEqual(2);
      expect(name.length).toBeLessThanOrEqual(6);
    }
  });

  it('gives every AI a mini-character from the eight avatars', () => {
    for (let i = 0; i < AI_NICKNAMES.length; i++) {
      const identity = aiIdentityAt(i);
      expect(identity.name).toBe(AI_NICKNAMES[i]);
      expect(isAvatarId(identity.avatarId)).toBe(true);
    }
  });

  it('picks unused identities so a room never repeats an AI name', () => {
    const used: string[] = ['나'];
    for (let i = 0; i < 5; i++) {
      const identity = pickAiIdentity(used);
      expect(used).not.toContain(identity.name);
      used.push(identity.name);
    }
    expect(new Set(used).size).toBe(6);
  });

  it('blocks humans from every reserved AI nickname (normalised)', () => {
    for (const name of AI_NICKNAMES) {
      expect(isAiNickname(name)).toBe(true);
      expect(validateNickname(name).ok).toBe(false);
      expect(validateNickname(` ${name} `).ok).toBe(false);
      expect(validateNickname(name.toUpperCase()).ok).toBe(false);
    }
    expect(isAiNickname('예링')).toBe(false);
    expect(validateNickname('예링').ok).toBe(true);
  });

  it('reports a clear Korean error for a reserved name', () => {
    const result = validateNickname('루나');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('AI');
  });
});

describe('nickname rules', () => {
  it('checks length, characters and empty input', () => {
    expect(validateNickname('').ok).toBe(false);
    expect(validateNickname('', { allowEmpty: true }).ok).toBe(true);
    expect(validateNickname('a').ok).toBe(true);
    expect(validateNickname('가').ok).toBe(true);
    expect(validateNickname('가나다라마바사아자차카타파하가나').ok).toBe(false);
    expect(validateNickname('나쁜 이름!').ok).toBe(true);
    expect(validateNickname('나쁜😀이름').ok).toBe(false);
    expect(validateNickname('테트리스_king-1').ok).toBe(true);
  });

  it('generates clean, valid Korean nicknames', () => {
    let seed = 1;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const name = generateNickname(random, seen);
      expect(validateNickname(name).ok).toBe(true);
      expect(isAiNickname(name)).toBe(false);
      seen.add(name);
    }
    expect(seen.size).toBe(30);
  });
});

describe('avatarId persistence', () => {
  it('defaults to the slime and survives sanitising', () => {
    expect(defaultProfile().avatarId).toBe(DEFAULT_AVATAR_ID);
    expect(sanitizeProfile({ avatarId: 'fox' }).avatarId).toBe('fox');
    expect(sanitizeProfile({ avatarId: 'not-a-character' }).avatarId).toBe(DEFAULT_AVATAR_ID);
  });

  it('drops an AI nickname smuggled into a human profile', () => {
    expect(sanitizeProfile({ nickname: '루나' }).nickname).toBe('');
    expect(sanitizeProfile({ nickname: '예링' }).nickname).toBe('예링');
    expect(sanitizeProfile({ nickname: '가' }).nickname).toBe('가');
    expect(sanitizeProfile({ nickname: '예링  짱' }).nickname).toBe('예링 짱');
  });

  it('exposes exactly eight avatars', () => {
    expect(AVATAR_IDS).toHaveLength(8);
    expect(new Set(AVATAR_IDS).size).toBe(8);
  });
});
