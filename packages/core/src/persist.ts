import type { TeamMode } from './protocol.js';
import { createRankState, sanitizeRankState, type RankState } from './rank.js';
import { DEFAULT_INPUT, type GameMode } from './types.js';

/**
 * The player's auto-saved profile. Everything here goes through
 * `sanitizeProfile` before use, so corrupted or hand-edited localStorage can
 * never break the game: unknown fields are dropped and bad values fall back to
 * defaults.
 */

export const PROFILE_VERSION = 1;
export const NICKNAME_MAX = 14;

export interface PlayerSettings {
  das: number;
  arr: number;
  softDrop: number;
  muted: boolean;
  volume: number;
}

export interface MatchPreference {
  mode: GameMode;
  teamMode: TeamMode;
}

export interface PlayerProfile {
  version: typeof PROFILE_VERSION;
  nickname: string;
  rank: RankState;
  settings: PlayerSettings;
  preference: MatchPreference;
  updatedAt: number;
}

export const DEFAULT_SETTINGS: PlayerSettings = {
  das: DEFAULT_INPUT.das,
  arr: DEFAULT_INPUT.arr,
  softDrop: DEFAULT_INPUT.softDrop,
  muted: false,
  volume: 0.7
};

export const DEFAULT_PREFERENCE: MatchPreference = { mode: 'item', teamMode: 'solo' };

export function defaultProfile(): PlayerProfile {
  return {
    version: PROFILE_VERSION,
    nickname: '',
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

  const nickname =
    typeof data.nickname === 'string'
      ? data.nickname.trim().slice(0, NICKNAME_MAX)
      : base.nickname;

  const settingsRaw =
    data.settings && typeof data.settings === 'object'
      ? (data.settings as Record<string, unknown>)
      : {};
  const preferenceRaw =
    data.preference && typeof data.preference === 'object'
      ? (data.preference as Record<string, unknown>)
      : {};

  const settings: PlayerSettings = {
    das: Math.round(clampNumber(settingsRaw.das, 0, 500, base.settings.das)),
    arr: Math.round(clampNumber(settingsRaw.arr, 0, 300, base.settings.arr)),
    softDrop: Math.round(clampNumber(settingsRaw.softDrop, 1, 60, base.settings.softDrop)),
    muted: typeof settingsRaw.muted === 'boolean' ? settingsRaw.muted : base.settings.muted,
    volume: Math.round(clampNumber(settingsRaw.volume, 0, 1, base.settings.volume) * 100) / 100
  };

  const preference: MatchPreference = {
    mode: isMode(preferenceRaw.mode) ? preferenceRaw.mode : base.preference.mode,
    teamMode: isTeamMode(preferenceRaw.teamMode) ? preferenceRaw.teamMode : base.preference.teamMode
  };

  return {
    version: PROFILE_VERSION,
    nickname,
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
