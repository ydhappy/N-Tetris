import {
  PROFILE_VERSION,
  ProfileCipher,
  defaultProfile,
  loadStoredProfile,
  sanitizeProfile,
  saveStoredProfile,
  type PlayerProfile,
  type ProfileSource,
  type SealMode
} from '@ntetris/core';

/**
 * Auto-saving profile store backed by `localStorage`.
 *
 * Every mutation is re-validated through the core sanitiser, writes are
 * debounced, and read/write failures (private mode, quota, corrupted JSON)
 * degrade to an in-memory profile instead of breaking the game.
 *
 * The stored value is sealed by `ProfileCipher`: the nickname, rank and
 * settings never appear in `localStorage` in plaintext, a legacy plaintext
 * profile is migrated on first load, and a payload that fails authentication
 * falls back to defaults instead of being trusted.
 */

const SAVE_DELAY_MS = 220;

function pageOrigin(): string {
  try {
    return window.location.origin || `${window.location.protocol}//${window.location.host}`;
  } catch {
    return 'unknown';
  }
}

function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

class ProfileStore {
  private profile: PlayerProfile = defaultProfile();
  private readonly store: Storage | null = localStore();
  private readonly cipher = new ProfileCipher({ origin: pageOrigin(), scope: 'profile' });
  private readonly loaded: Promise<void>;
  private readonly listeners = new Set<() => void>();
  private hydrated = false;
  private dirty = false;
  private timer: number | null = null;
  private storageOk = true;
  private source: ProfileSource = 'empty';
  private mode: SealMode | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor() {
    this.loaded = this.hydrate();
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => this.flush());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flush();
      });
    }
  }

  /** Resolves once the stored profile has been read (and migrated). */
  get ready(): Promise<void> {
    return this.loaded;
  }

  get value(): PlayerProfile {
    return this.profile;
  }

  get canPersist(): boolean {
    return this.storageOk && this.store !== null;
  }

  /** How the current slot is sealed: AES-GCM, the fallback, or nothing yet. */
  get protection(): SealMode | null {
    return this.mode;
  }

  /** True only when the payload is genuinely AES-GCM encrypted. */
  get encrypted(): boolean {
    return this.mode === 'aes-gcm';
  }

  /** What was found in storage on load (does not change on later saves). */
  get profileSource(): ProfileSource {
    return this.source;
  }

  /** True when the stored profile failed verification and defaults were used. */
  get recovered(): boolean {
    return this.source === 'damaged';
  }

  /** Notified after hydration and after every successful write. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Mutates the profile in place, re-validates it and schedules a save. */
  update(mutator: (profile: PlayerProfile) => void): PlayerProfile {
    try {
      mutator(this.profile);
    } catch {
      /* a bad mutator must never crash the UI */
    }
    this.profile = sanitizeProfile(this.profile);
    this.dirty = true;
    if (this.hydrated) this.schedule();
    return this.profile;
  }

  replace(next: PlayerProfile): PlayerProfile {
    this.profile = sanitizeProfile({ ...next, version: PROFILE_VERSION });
    this.dirty = true;
    if (this.hydrated) this.schedule();
    return this.profile;
  }

  /** Writes now, best effort (used when the tab is going away). */
  flush(): void {
    void this.persist();
  }

  /** Writes now and resolves once the sealed payload is in storage. */
  async saveNow(): Promise<void> {
    this.dirty = true;
    if (!this.hydrated) await this.loaded;
    await this.persist();
  }

  private schedule(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.persist();
    }, SAVE_DELAY_MS);
  }

  private async persist(): Promise<void> {
    if (!this.hydrated) await this.loaded;
    if (!this.dirty && this.source === 'encrypted') return;
    const snapshot = this.profile;
    this.dirty = false;
    const store = this.store;
    if (!store) {
      this.storageOk = false;
      this.notify();
      return;
    }
    // Serialise writes so an older profile never lands after a newer one.
    this.writeQueue = this.writeQueue.then(async () => {
      try {
        await saveStoredProfile(store, this.cipher, snapshot);
        this.storageOk = true;
        this.mode = this.cipher.mode;
      } catch {
        this.storageOk = false;
      }
    });
    await this.writeQueue;
    this.notify();
  }

  private async hydrate(): Promise<void> {
    const store = this.store;
    if (!store) {
      this.storageOk = false;
      this.hydrated = true;
      this.notify();
      return;
    }
    try {
      const stored = await loadStoredProfile(store, this.cipher);
      this.profile = stored.profile;
      this.source = stored.source;
      this.mode = stored.mode;
      if (stored.rewrite) this.dirty = true;
    } catch {
      this.storageOk = false;
    }
    this.hydrated = true;
    if (this.dirty) this.schedule();
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* a broken listener must not break saving */
      }
    }
  }
}

export const profileStore = new ProfileStore();
