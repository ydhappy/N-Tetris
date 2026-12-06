import {
  PROFILE_VERSION,
  parseProfile,
  sanitizeProfile,
  serializeProfile,
  type PlayerProfile
} from '@ntetris/core';

/**
 * Auto-saving profile store backed by `localStorage`.
 *
 * Every mutation is re-validated through the core sanitiser, writes are
 * debounced, and read/write failures (private mode, quota, corrupted JSON)
 * degrade to an in-memory profile instead of breaking the game.
 */

const PROFILE_KEY = 'nt_profile_v1';
const LEGACY_NAME_KEY = 'nt_name';
const SAVE_DELAY_MS = 220;

class ProfileStore {
  private profile: PlayerProfile;
  private timer: number | null = null;
  private storageOk = true;

  constructor() {
    this.profile = this.read();
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => this.flush());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flush();
      });
    }
  }

  get value(): PlayerProfile {
    return this.profile;
  }

  get canPersist(): boolean {
    return this.storageOk;
  }

  /** Mutates the profile in place, re-validates it and schedules a save. */
  update(mutator: (profile: PlayerProfile) => void): PlayerProfile {
    try {
      mutator(this.profile);
    } catch {
      /* a bad mutator must never crash the UI */
    }
    this.profile = sanitizeProfile(this.profile);
    this.schedule();
    return this.profile;
  }

  replace(next: PlayerProfile): PlayerProfile {
    this.profile = sanitizeProfile({ ...next, version: PROFILE_VERSION });
    this.schedule();
    return this.profile;
  }

  flush(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      window.localStorage.setItem(PROFILE_KEY, serializeProfile(this.profile));
      if (this.profile.nickname) {
        window.localStorage.setItem(LEGACY_NAME_KEY, this.profile.nickname);
      }
      this.storageOk = true;
    } catch {
      this.storageOk = false;
    }
  }

  private schedule(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }

  private read(): PlayerProfile {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(PROFILE_KEY);
    } catch {
      this.storageOk = false;
    }
    const profile = parseProfile(raw);
    if (!profile.nickname) {
      try {
        const legacy = window.localStorage.getItem(LEGACY_NAME_KEY);
        if (legacy) profile.nickname = legacy.slice(0, 14);
      } catch {
        /* no legacy key */
      }
    }
    return sanitizeProfile(profile);
  }
}

export const profileStore = new ProfileStore();
