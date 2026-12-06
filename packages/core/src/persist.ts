import { ProfileCipher, isSealedPayload, type SealMode } from './crypto.js';
import { DEFAULT_AVATAR_ID, isAiNickname, isAvatarId, type AvatarId } from './identity.js';
import type { TeamMode } from './protocol.js';
import { createRankState, sanitizeRankState, type RankState } from './rank.js';
import { type GameMode } from './types.js';

/**
 * The player's auto-saved profile. Everything here goes through
 * `sanitizeProfile` before use, so corrupted or hand-edited localStorage can
 * never break the game: unknown fields are dropped and bad values fall back to
 * defaults.
 */

export const PROFILE_VERSION = 1;
export const NICKNAME_MAX = 14;
/** Storage slot holding the sealed profile. */
export const PROFILE_STORAGE_KEY = 'nt_profile_v1';
/** Older builds cached the nickname here in plaintext; migrated then purged. */
export const LEGACY_NICKNAME_KEY = 'nt_name';

export interface PlayerSettings {
  /** Background music on/off. */
  bgm: boolean;
  /** Background music volume, 0..1. */
  bgmVolume: number;
  /** Sound effects on/off. */
  sfx: boolean;
  /** Sound effect volume, 0..1. */
  sfxVolume: number;
}

export interface MatchPreference {
  mode: GameMode;
  teamMode: TeamMode;
}

export interface PlayerProfile {
  version: typeof PROFILE_VERSION;
  nickname: string;
  /** Chosen pixel mini-character, shown in the lobby, room and arena. */
  avatarId: AvatarId;
  rank: RankState;
  settings: PlayerSettings;
  preference: MatchPreference;
  updatedAt: number;
}

export const DEFAULT_SETTINGS: PlayerSettings = {
  bgm: true,
  bgmVolume: 0.35,
  sfx: true,
  sfxVolume: 0.7
};

export const DEFAULT_PREFERENCE: MatchPreference = { mode: 'item', teamMode: 'solo' };

export function defaultProfile(): PlayerProfile {
  return {
    version: PROFILE_VERSION,
    nickname: '',
    avatarId: DEFAULT_AVATAR_ID,
    rank: createRankState(),
    settings: { ...DEFAULT_SETTINGS },
    preference: { ...DEFAULT_PREFERENCE },
    updatedAt: 0
  };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function isMode(value: unknown): value is GameMode {
  return value === 'item' || value === 'normal';
}

function isTeamMode(value: unknown): value is TeamMode {
  return value === 'solo' || value === 'team2' || value === 'team3';
}

/** Validates a whole profile. Never throws, always returns a complete object. */
export function sanitizeProfile(raw: unknown): PlayerProfile {
  const base = defaultProfile();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const data = raw as Record<string, unknown>;

  // A nickname reserved for AI bots can never survive in a human profile, even
  // if it was written there by an older build or by hand; a too-short value is
  // treated as "no nickname yet" so the first-visit gate runs again.
  const rawNickname =
    typeof data.nickname === 'string'
      ? data.nickname.replace(/\s+/g, ' ').trim().slice(0, NICKNAME_MAX)
      : base.nickname;
  const nickname = rawNickname && !isAiNickname(rawNickname) ? rawNickname : '';
  const avatarId: AvatarId = isAvatarId(data.avatarId) ? data.avatarId : base.avatarId;

  const settingsRaw =
    data.settings && typeof data.settings === 'object'
      ? (data.settings as Record<string, unknown>)
      : {};
  const preferenceRaw =
    data.preference && typeof data.preference === 'object'
      ? (data.preference as Record<string, unknown>)
      : {};

  const settings: PlayerSettings = {
    bgm: typeof settingsRaw.bgm === 'boolean' ? settingsRaw.bgm : base.settings.bgm,
    bgmVolume: Math.round(clampNumber(settingsRaw.bgmVolume, 0, 1, base.settings.bgmVolume) * 100) / 100,
    sfx: typeof settingsRaw.sfx === 'boolean' ? settingsRaw.sfx : base.settings.sfx,
    sfxVolume: Math.round(clampNumber(settingsRaw.sfxVolume, 0, 1, base.settings.sfxVolume) * 100) / 100
  };

  const preference: MatchPreference = {
    mode: isMode(preferenceRaw.mode) ? preferenceRaw.mode : base.preference.mode,
    teamMode: isTeamMode(preferenceRaw.teamMode) ? preferenceRaw.teamMode : base.preference.teamMode
  };

  return {
    version: PROFILE_VERSION,
    nickname,
    avatarId,
    rank: sanitizeRankState(data.rank),
    settings,
    preference,
    updatedAt: Math.max(0, clampNumber(data.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0))
  };
}

/** JSON.parse that treats garbage as "no profile yet". */
export function parseProfile(text: string | null | undefined): PlayerProfile {
  if (!text) return defaultProfile();
  try {
    return sanitizeProfile(JSON.parse(text));
  } catch {
    return defaultProfile();
  }
}

export function serializeProfile(profile: PlayerProfile): string {
  return JSON.stringify(sanitizeProfile(profile));
}

/* ------------------------------------------------------------------ *
 * sealed storage
 * ------------------------------------------------------------------ */

/** The tiny slice of `Storage` this module needs (keeps it testable in Node). */
export interface ProfileStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/**
 * `empty`: nothing stored yet. `plaintext`: a legacy unencrypted profile that
 * gets migrated. `encrypted`: a sealed profile that opened successfully.
 * `damaged`: the stored value failed authentication (tampering) or could not
 * be opened in this environment; defaults are used instead.
 */
export type ProfileSource = 'empty' | 'plaintext' | 'encrypted' | 'damaged';

export interface StoredProfile {
  profile: PlayerProfile;
  source: ProfileSource;
  /** How the stored payload was sealed, or null when nothing is stored. */
  mode: SealMode | null;
  /** The slot should be rewritten (migration, recovery, legacy cleanup). */
  rewrite: boolean;
}

/**
 * Reads the profile out of storage, sealing-aware:
 *
 *  - sealed payloads are decrypted and authenticated, tampering falls back to
 *    defaults instead of being trusted;
 *  - legacy plaintext JSON is parsed and flagged for migration;
 *  - the old plaintext `nt_name` nickname cache is merged and then purged, so
 *    no plaintext nickname survives in storage.
 */
export async function loadStoredProfile(
  storage: ProfileStorage,
  cipher: ProfileCipher
): Promise<StoredProfile> {
  let raw: string | null = null;
  try {
    raw = storage.getItem(PROFILE_STORAGE_KEY);
  } catch {
    return { profile: defaultProfile(), source: 'empty', mode: null, rewrite: false };
  }

  let profile = defaultProfile();
  let source: ProfileSource = 'empty';
  let mode: SealMode | null = null;
  let rewrite = false;

  if (raw) {
    if (isSealedPayload(raw)) {
      const opened = await cipher.open(raw);
      if (opened.ok) {
        profile = parseProfile(opened.text);
        source = 'encrypted';
        mode = opened.mode;
      } else if (opened.reason === 'unsupported') {
        // Sealed with Web Crypto but this context cannot open it: start fresh
        // without destroying the payload (another context may still read it).
        source = 'damaged';
      } else {
        // Failed authentication or unreadable format: refuse the contents and
        // let the caller overwrite the slot with a clean sealed profile.
        source = 'damaged';
        rewrite = true;
      }
    } else {
      profile = parseProfile(raw);
      source = 'plaintext';
      rewrite = true;
    }
  }

  let legacy: string | null = null;
  try {
    legacy = storage.getItem(LEGACY_NICKNAME_KEY);
  } catch {
    legacy = null;
  }
  if (legacy) {
    if (!profile.nickname) profile.nickname = legacy.slice(0, NICKNAME_MAX);
    try {
      storage.removeItem?.(LEGACY_NICKNAME_KEY);
    } catch {
      /* keep going: the save path retries the purge */
    }
    rewrite = true;
  }

  return { profile: sanitizeProfile(profile), source, mode, rewrite };
}

/**
 * Seals and writes the profile. Returns the envelope that was stored, so the
 * caller can inspect (or test) exactly what reached `localStorage`.
 */
export async function saveStoredProfile(
  storage: ProfileStorage,
  cipher: ProfileCipher,
  profile: PlayerProfile
): Promise<string> {
  const sealed = await cipher.seal(serializeProfile(profile));
  storage.setItem(PROFILE_STORAGE_KEY, sealed);
  try {
    storage.removeItem?.(LEGACY_NICKNAME_KEY);
  } catch {
    /* the plaintext nickname cache is gone in the normal case */
  }
  return sealed;
}
