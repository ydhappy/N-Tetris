import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  LEGACY_NICKNAME_KEY,
  PROFILE_STORAGE_KEY,
  PROFILE_VERSION,
  ProfileCipher,
  defaultProfile,
  fromBase64,
  isSealedPayload,
  loadStoredProfile,
  parseProfile,
  sanitizeProfile,
  saveStoredProfile,
  serializeProfile,
  toBase64,
  type ProfileStorage
} from '../src/index.js';

const ORIGIN = 'https://ntetris.example';
const fast = { iterations: 1_000 };

/** Minimal in-memory `Storage` stand-in for Node. */
class MemoryStorage implements ProfileStorage {
  private data = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.data.set(key, value);
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  keys(): string[] {
    return [...this.data.keys()];
  }
}

function cipher(): ProfileCipher {
  return new ProfileCipher({ origin: ORIGIN, scope: 'profile' }, fast);
}

describe('profile persistence', () => {
  it('round-trips a complete profile', () => {
    const profile = defaultProfile();
    profile.nickname = '예링';
    profile.rank.rp = 512;
    profile.settings.bgm = false;
    profile.settings.bgmVolume = 0.15;
    profile.preference.teamMode = 'team2';

    const restored = parseProfile(serializeProfile(profile));
    expect(restored.nickname).toBe('예링');
    expect(restored.rank.rp).toBe(512);
    expect(restored.settings.bgm).toBe(false);
    expect(restored.settings.bgmVolume).toBe(0.15);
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
        settings: { das: -20, arr: 9999, softDrop: 0, bgm: 'yes', bgmVolume: 4, sfx: false, sfxVolume: -3 },
        preference: { mode: 'battle', teamMode: 'team9' },
        evil: '<script>'
      })
    );
    const safe = sanitizeProfile(raw);
    expect(safe.version).toBe(PROFILE_VERSION);
    expect(safe.nickname.length).toBeLessThanOrEqual(14);
    expect(safe.rank.rp).toBe(1200);
    expect(safe.settings.bgm).toBe(DEFAULT_SETTINGS.bgm);
    expect(safe.settings.bgmVolume).toBe(1);
    expect(safe.settings.sfx).toBe(false);
    expect(safe.settings.sfxVolume).toBe(0);
    // Removed settings (DAS/ARR/soft drop/mute) are dropped, not trusted.
    expect('das' in safe.settings).toBe(false);
    expect('muted' in safe.settings).toBe(false);
    expect(safe.preference.mode).toBe('item');
    expect(safe.preference.teamMode).toBe('solo');
    expect('evil' in safe).toBe(false);
  });

  it('keeps a valid preferred mode and team mode', () => {
    const safe = sanitizeProfile({ preference: { mode: 'normal', teamMode: 'team3' } });
    expect(safe.preference).toEqual({ mode: 'normal', teamMode: 'team3' });
  });
});

describe('sealed profile storage', () => {
  it('reports an empty slot without writing anything', async () => {
    const storage = new MemoryStorage();
    const loaded = await loadStoredProfile(storage, cipher());
    expect(loaded.source).toBe('empty');
    expect(loaded.profile).toEqual(defaultProfile());
    expect(loaded.rewrite).toBe(false);
    expect(storage.keys()).toEqual([]);
  });

  it('writes only ciphertext and reads it back', async () => {
    const storage = new MemoryStorage();
    const profile = defaultProfile();
    profile.nickname = '예링';
    profile.rank.rp = 512;
    profile.settings.bgm = false;
    profile.settings.bgmVolume = 0.15;
    profile.preference.teamMode = 'team3';

    const sealed = await saveStoredProfile(storage, cipher(), profile);
    const stored = storage.getItem(PROFILE_STORAGE_KEY) as string;
    expect(stored).toBe(sealed);
    expect(isSealedPayload(stored)).toBe(true);
    expect(stored).not.toContain('예링');
    expect(stored).not.toContain('nickname');
    expect((JSON.parse(stored) as { alg: string }).alg).toBe('AES-GCM');

    const loaded = await loadStoredProfile(storage, cipher());
    expect(loaded.source).toBe('encrypted');
    expect(loaded.mode).toBe('aes-gcm');
    expect(loaded.rewrite).toBe(false);
    expect(loaded.profile.nickname).toBe('예링');
    expect(loaded.profile.rank.rp).toBe(512);
    expect(loaded.profile.settings.bgm).toBe(false);
    expect(loaded.profile.settings.bgmVolume).toBe(0.15);
    expect(loaded.profile.preference.teamMode).toBe('team3');
  });

  it('migrates a legacy plaintext profile into the sealed format', async () => {
    const legacyProfile = serializeProfile({
      ...defaultProfile(),
      nickname: '예링',
      rank: { rp: 512, wins: 7, losses: 3, draws: 0, lines: 210, games: 10 },
      settings: { ...DEFAULT_SETTINGS, bgm: false, bgmVolume: 0.15 }
    });
    const storage = new MemoryStorage({
      [PROFILE_STORAGE_KEY]: legacyProfile,
      [LEGACY_NICKNAME_KEY]: '예링'
    });

    const loaded = await loadStoredProfile(storage, cipher());
    expect(loaded.source).toBe('plaintext');
    expect(loaded.rewrite).toBe(true);
    expect(loaded.profile.nickname).toBe('예링');
    expect(loaded.profile.rank.rp).toBe(512);
    // The plaintext nickname cache is purged on read.
    expect(storage.getItem(LEGACY_NICKNAME_KEY)).toBeNull();

    await saveStoredProfile(storage, cipher(), loaded.profile);
    const migrated = storage.getItem(PROFILE_STORAGE_KEY) as string;
    expect(isSealedPayload(migrated)).toBe(true);
    expect(migrated).not.toContain('예링');

    const reloaded = await loadStoredProfile(storage, cipher());
    expect(reloaded.source).toBe('encrypted');
    expect(reloaded.profile.nickname).toBe('예링');
    expect(reloaded.profile.rank.rp).toBe(512);
    expect(reloaded.profile.settings.bgm).toBe(false);
    expect(reloaded.profile.settings.bgmVolume).toBe(0.15);
  });

  it('falls back to defaults when the stored payload was tampered with', async () => {
    const storage = new MemoryStorage();
    const profile = defaultProfile();
    profile.nickname = '예링';
    profile.rank.rp = 900;
    await saveStoredProfile(storage, cipher(), profile);

    const envelope = JSON.parse(storage.getItem(PROFILE_STORAGE_KEY) as string);
    const bytes = fromBase64(envelope.ct as string);
    bytes![3] ^= 0xff;
    envelope.ct = toBase64(bytes!);
    storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(envelope));

    const loaded = await loadStoredProfile(storage, cipher());
    expect(loaded.source).toBe('damaged');
    expect(loaded.rewrite).toBe(true);
    expect(loaded.profile).toEqual(defaultProfile());
    expect(loaded.profile.nickname).not.toBe('예링');
  });

  it('does not trust a foreign payload sealed for another origin', async () => {
    const storage = new MemoryStorage();
    const profile = defaultProfile();
    profile.nickname = '예링';
    const foreign = new ProfileCipher({ origin: 'https://elsewhere.example', scope: 'profile' }, fast);
    await saveStoredProfile(storage, foreign, profile);

    const loaded = await loadStoredProfile(storage, cipher());
    expect(loaded.source).toBe('damaged');
    expect(loaded.profile).toEqual(defaultProfile());
  });

  it('migrates a bare legacy nickname with no profile yet', async () => {
    const storage = new MemoryStorage({ [LEGACY_NICKNAME_KEY]: '옛닉네임' });
    const loaded = await loadStoredProfile(storage, cipher());
    expect(loaded.profile.nickname).toBe('옛닉네임');
    expect(loaded.rewrite).toBe(true);
    expect(storage.getItem(LEGACY_NICKNAME_KEY)).toBeNull();
  });
});
