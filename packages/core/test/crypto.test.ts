import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PBKDF2_ITERATIONS,
  ProfileCipher,
  SEALED_TAG,
  fromBase64,
  isSealedPayload,
  toBase64
} from '../src/index.js';

/**
 * These run against the real Web Crypto implementation of the host runtime
 * (Node 20+ exposes `globalThis.crypto`), plus a stubbed global without
 * `subtle` to exercise the fallback path.
 */

const ORIGIN = 'https://ntetris.example';
const ctx = { origin: ORIGIN, scope: 'profile' };
const fast = { iterations: 1_000 };

function sampleProfileText(): string {
  return JSON.stringify({
    version: 1,
    nickname: '예링',
    rank: { rp: 512, wins: 7, losses: 3, draws: 0, lines: 210, games: 10 },
    settings: { das: 100, arr: 30, softDrop: 20, muted: false, volume: 0.7 },
    updatedAt: 1_700_000_000_000
  });
}

function envelope(payload: string): Record<string, string | number> {
  return JSON.parse(payload) as Record<string, string | number>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('profile cipher (AES-GCM)', () => {
  it('reports aes-gcm when Web Crypto is available', () => {
    expect(new ProfileCipher(ctx, fast).mode).toBe('aes-gcm');
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(100_000);
  });

  it('round-trips the profile without leaking plaintext', async () => {
    const cipher = new ProfileCipher(ctx, fast);
    const text = sampleProfileText();
    const sealed = await cipher.seal(text);

    expect(isSealedPayload(sealed)).toBe(true);
    expect(sealed).not.toContain('예링');
    expect(sealed).not.toContain('nickname');
    expect(sealed).not.toContain('settings');
    expect(envelope(sealed).t).toBe(SEALED_TAG);
    expect(envelope(sealed).alg).toBe('AES-GCM');

    const opened = await cipher.open(sealed);
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect(opened.text).toBe(text);
      expect(opened.mode).toBe('aes-gcm');
    }
  });

  it('uses a fresh IV for every write', async () => {
    const cipher = new ProfileCipher(ctx, fast);
    const first = envelope(await cipher.seal(sampleProfileText()));
    const second = envelope(await cipher.seal(sampleProfileText()));
    expect(first.iv).not.toBe(second.iv);
    expect(first.ct).not.toBe(second.ct);
  });

  it('rejects an edited ciphertext (GCM tag mismatch)', async () => {
    const cipher = new ProfileCipher(ctx, fast);
    const data = envelope(await cipher.seal(sampleProfileText()));
    const ct = fromBase64(data.ct as string);
    expect(ct).not.toBeNull();
    ct![5] ^= 0x01;
    data.ct = toBase64(ct!);

    const opened = await cipher.open(JSON.stringify(data));
    expect(opened.ok).toBe(false);
    if (!opened.ok) expect(opened.reason).toBe('tampered');
  });

  it('rejects an edited salt or IV', async () => {
    const cipher = new ProfileCipher(ctx, fast);
    const sealed = await cipher.seal(sampleProfileText());

    const saltEdit = envelope(sealed);
    const salt = fromBase64(saltEdit.salt as string);
    salt![0] ^= 0x7f;
    saltEdit.salt = toBase64(salt!);
    const openedSalt = await cipher.open(JSON.stringify(saltEdit));
    expect(openedSalt.ok).toBe(false);

    const ivEdit = envelope(sealed);
    const iv = fromBase64(ivEdit.iv as string);
    iv![0] ^= 0x7f;
    ivEdit.iv = toBase64(iv!);
    const openedIv = await cipher.open(JSON.stringify(ivEdit));
    expect(openedIv.ok).toBe(false);
  });

  it('binds the payload to its origin (copying it elsewhere fails)', async () => {
    const sealed = await new ProfileCipher(ctx, fast).seal(sampleProfileText());
    const other = new ProfileCipher({ origin: 'https://evil.example', scope: 'profile' }, fast);
    const opened = await other.open(sealed);
    expect(opened.ok).toBe(false);
    if (!opened.ok) expect(opened.reason).toBe('tampered');
  });

  it('rejects plain JSON and random strings as "format"', async () => {
    const cipher = new ProfileCipher(ctx, fast);
    expect(isSealedPayload(sampleProfileText())).toBe(false);
    expect(isSealedPayload(null)).toBe(false);
    expect(isSealedPayload('ntsealed1')).toBe(false);
    await expect(cipher.open(sampleProfileText())).resolves.toEqual({ ok: false, reason: 'format' });
    await expect(cipher.open('{"t":"ntsealed1"}')).resolves.toEqual({ ok: false, reason: 'format' });
    await expect(cipher.open('')).resolves.toEqual({ ok: false, reason: 'format' });
  });

  it('reports "unsupported" when the payload needs Web Crypto and it is gone', async () => {
    const sealed = await new ProfileCipher(ctx, fast).seal(sampleProfileText());
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) });
    const opened = await new ProfileCipher(ctx, fast).open(sealed);
    expect(opened).toEqual({ ok: false, reason: 'unsupported' });
  });
});

describe('profile cipher (no Web Crypto fallback)', () => {
  function withoutSubtle(): void {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) });
  }

  it('round-trips through the obfuscation fallback without plaintext', async () => {
    withoutSubtle();
    const cipher = new ProfileCipher(ctx, fast);
    expect(cipher.mode).toBe('obfuscated');

    const text = sampleProfileText();
    const sealed = await cipher.seal(text);
    expect(isSealedPayload(sealed)).toBe(true);
    expect(envelope(sealed).alg).toBe('XOR-FNV');
    expect(sealed).not.toContain('예링');

    const opened = await cipher.open(sealed);
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect(opened.text).toBe(text);
      expect(opened.mode).toBe('obfuscated');
    }
  });

  it('rejects a tampered fallback payload', async () => {
    withoutSubtle();
    const cipher = new ProfileCipher(ctx, fast);
    const data = envelope(await cipher.seal(sampleProfileText()));
    const ct = fromBase64(data.ct as string);
    ct![0] ^= 0x10;
    data.ct = toBase64(ct!);

    const opened = await cipher.open(JSON.stringify(data));
    expect(opened.ok).toBe(false);
    if (!opened.ok) expect(opened.reason).toBe('tampered');
  });

  it('rejects a forged integrity tag', async () => {
    withoutSubtle();
    const cipher = new ProfileCipher(ctx, fast);
    const data = envelope(await cipher.seal(sampleProfileText()));
    data.mac = '0000000000000000';
    const opened = await cipher.open(JSON.stringify(data));
    expect(opened.ok).toBe(false);
  });
});
