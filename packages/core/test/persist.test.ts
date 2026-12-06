import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  PROFILE_VERSION,
  defaultProfile,
  parseProfile,
  sanitizeProfile,
  serializeProfile
} from '../src/index.js';

describe('profile persistence', () => {
  it('round-trips a complete profile', () => {
    const profile = defaultProfile();
    profile.nickname = '예링';
    profile.rank.rp = 512;
    profile.settings.das = 100;
    profile.settings.muted = true;
    profile.preference.teamMode = 'team2';

    const restored = parseProfile(serializeProfile(profile));
    expect(restored.nickname).toBe('예링');
    expect(restored.rank.rp).toBe(512);
    expect(restored.settings.das).toBe(100);
    expect(restored.settings.muted).toBe(true);
    expect(restored.preference.teamMode).toBe('team2');
    expect(restored.version).toBe(PROFILE_VERSION);
  });

  it('falls back to defaults on corrupt JSON', () => {
    expect(parseProfile('{not json')).toEqual(defaultProfile());
    expect(parseProfile('null')).toEqual(defaultProfile());
    expect(parseProfile(undefined)).toEqual(defaultProfile());
  });

  it('drops unknown fields and clamps out-of-range settings', () => {
    const raw = JSON.parse(
      JSON.stringify({
        version: 99,
        nickname: '  a very long nickname indeed  ',
        rank: { rp: '1200', wins: 3 },
        settings: { das: -20, arr: 9999, softDrop: 0, volume: 4, muted: 'yes' },
        preference: { mode: 'battle', teamMode: 'team9' },
        evil: '<script>'
      })
    );
    const safe = sanitizeProfile(raw);
    expect(safe.version).toBe(PROFILE_VERSION);
    expect(safe.nickname.length).toBeLessThanOrEqual(14);
    expect(safe.rank.rp).toBe(1200);
    expect(safe.settings.das).toBe(0);
    expect(safe.settings.arr).toBe(300);
    expect(safe.settings.softDrop).toBe(1);
    expect(safe.settings.volume).toBe(1);
    expect(safe.settings.muted).toBe(DEFAULT_SETTINGS.muted);
    expect(safe.preference.mode).toBe('item');
    expect(safe.preference.teamMode).toBe('solo');
    expect('evil' in safe).toBe(false);
  });

  it('keeps a valid preferred mode and team mode', () => {
    const safe = sanitizeProfile({ preference: { mode: 'normal', teamMode: 'team3' } });
    expect(safe.preference).toEqual({ mode: 'normal', teamMode: 'team3' });
  });
});
