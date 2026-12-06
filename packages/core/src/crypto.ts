/**
 * Sealing (encryption + integrity) for the saved player profile.
 *
 * The profile never leaves the browser, but `localStorage` is readable by any
 * script on the origin, survives in backups, and is easy to hand-edit. Every
 * write is therefore sealed before it reaches storage:
 *
 *  - **AES-256-GCM** through the Web Crypto API, with a fresh random 96-bit IV
 *    for every write. The GCM tag doubles as the integrity check, so a single
 *    edited byte (nickname, RP, settings) makes decryption fail.
 *  - The origin and app scope are bound as *additional authenticated data*, so
 *    a payload copied to another origin (or another slot) also fails the tag.
 *  - The AES key is derived with **PBKDF2-SHA-256** from an app-scoped secret
 *    mixed with the page origin, using a random per-browser salt that travels
 *    with the payload.
 *
 * This is at-rest obfuscation, not a password vault: code running on the same
 * origin can derive the same key. What it guarantees is that the raw
 * `localStorage` value never contains the nickname, rank or settings in
 * plaintext, and that manual tampering fails closed instead of being trusted.
 *
 * Where `crypto.subtle` is unavailable (an insecure context, an old browser, a
 * bare Node runtime) the same envelope is written with an XOR keystream plus a
 * FNV-1a integrity tag. That keeps the game working and still keeps plaintext
 * out of storage; callers can tell the two apart through `ProfileCipher.mode`
 * and `OpenOutcome.mode`, and the UI only claims "encrypted" for AES-GCM.
 */

export const SEALED_TAG = 'ntsealed1';
/** PBKDF2 rounds used for the AES-GCM key. */
export const PBKDF2_ITERATIONS = 120_000;
const APP_SECRET = 'n-tetris:profile-seal:v1';
const AAD_PREFIX = 'n-tetris:profile:aad:v1';
const SALT_BYTES = 16;
const IV_BYTES = 12;

/** How a payload was sealed. */
export type SealMode = 'aes-gcm' | 'obfuscated';

/** Everything that scopes the key: the page origin plus an optional slot name. */
export interface SealContext {
  /** Origin the payload is bound to, e.g. `location.origin`. */
  origin: string;
  /** App scope mixed into the key and the AAD. Defaults to `profile`. */
  scope?: string;
}

export interface CipherOptions {
  /** PBKDF2 rounds; tests may lower this, the default is `PBKDF2_ITERATIONS`. */
  iterations?: number;
}

/** On-disk envelope. Field names are short to keep storage tiny. */
export interface SealedEnvelope {
  /** Format tag, always `SEALED_TAG`. */
  t: string;
  /** `AES-GCM` or the `XOR-FNV` fallback. */
  alg: string;
  kdf: string;
  iter: number;
  salt: string;
  iv: string;
  ct: string;
  /** Integrity tag for the fallback cipher only (AES-GCM has its own). */
  mac?: string;
}

export type OpenOutcome =
  | { ok: true; text: string; mode: SealMode }
  /** `format`: not a sealed payload. `tampered`: authentication failed. */
  | { ok: false; reason: 'format' | 'tampered' | 'unsupported' };

/* ------------------------------------------------------------------ *
 * environment shims (the core package has no DOM lib)
 * ------------------------------------------------------------------ */

interface SubtleLike {
  importKey(
    format: 'raw',
    keyData: Uint8Array,
    algorithm: { name: string },
    extractable: boolean,
    keyUsages: string[]
  ): Promise<unknown>;
  deriveKey(
    algorithm: { name: string; salt: Uint8Array; iterations: number; hash: string },
    baseKey: unknown,
    derivedKeyType: { name: string; length: number },
    extractable: boolean,
    keyUsages: string[]
  ): Promise<unknown>;
  encrypt(
    algorithm: { name: string; iv: Uint8Array; additionalData?: Uint8Array },
    key: unknown,
    data: Uint8Array
  ): Promise<ArrayBuffer>;
  decrypt(
    algorithm: { name: string; iv: Uint8Array; additionalData?: Uint8Array },
    key: unknown,
    data: Uint8Array
  ): Promise<ArrayBuffer>;
}

interface CryptoLike {
  subtle?: SubtleLike;
  getRandomValues?<T extends Uint8Array>(array: T): T;
}

function webCrypto(): CryptoLike | null {
  const value = (globalThis as { crypto?: CryptoLike }).crypto;
  return value ?? null;
}

function subtleCrypto(): SubtleLike | null {
  const value = webCrypto();
  return value && value.subtle ? value.subtle : null;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/* ------------------------------------------------------------------ *
 * byte helpers
 * ------------------------------------------------------------------ */

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(triplet >> 18) & 63];
    out += B64_CHARS[(triplet >> 12) & 63];
    out += i + 1 < bytes.length ? B64_CHARS[(triplet >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64_CHARS[triplet & 63] : '=';
  }
  return out;
}

export function fromBase64(text: string): Uint8Array | null {
  if (typeof text !== 'string' || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    return null;
  }
  const clean = text.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (let i = 0; i < clean.length; i++) {
    const value = B64_CHARS.indexOf(clean[i]);
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (buffer >> bits) & 0xff;
    }
  }
  return index === out.length ? out : out.subarray(0, index);
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const crypto = webCrypto();
  if (crypto && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
    return bytes;
  }
  for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function hex8(value: number): string {
  return (value >>> 0).toString(16).padStart(8, '0');
}

/** 32-bit FNV-1a, the cheap digest behind the fallback integrity tag. */
function fnv1a32(bytes: Uint8Array, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function integrityTag(material: Uint8Array): string {
  return hex8(fnv1a32(material)) + hex8(fnv1a32(material, 0x9e3779b9));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** xorshift32 keystream used only by the no-Web-Crypto fallback. */
function keystream(seed: number, length: number): Uint8Array {
  let state = seed >>> 0 || 0x9e3779b9;
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    out[i] = state & 0xff;
  }
  return out;
}

function xorBytes(data: Uint8Array, stream: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ stream[i % stream.length];
  return out;
}

/* ------------------------------------------------------------------ *
 * envelope
 * ------------------------------------------------------------------ */

/** True when the stored string looks like our sealed envelope. */
export function isSealedPayload(text: string | null | undefined): boolean {
  if (!text) return false;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return (value as Record<string, unknown>).t === SEALED_TAG;
  } catch {
    return false;
  }
}

function parseEnvelope(payload: string): SealedEnvelope | null {
  if (!isSealedPayload(payload)) return null;
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return null;
  }
  const { alg, kdf, iter, salt, iv, ct, mac } = value;
  if (typeof alg !== 'string' || typeof kdf !== 'string') return null;
  if (typeof iter !== 'number' || !Number.isFinite(iter) || iter < 1 || iter > 5_000_000) return null;
  if (typeof salt !== 'string' || typeof iv !== 'string' || typeof ct !== 'string') return null;
  const envelope: SealedEnvelope = { t: SEALED_TAG, alg, kdf, iter: Math.round(iter), salt, iv, ct };
  if (typeof mac === 'string') envelope.mac = mac;
  return envelope;
}

/* ------------------------------------------------------------------ *
 * cipher
 * ------------------------------------------------------------------ */

/**
 * One cipher instance per storage slot. The instance keeps the derived key and
 * its salt so repeated saves (`update()` is debounced, but still frequent) do
 * not pay the PBKDF2 cost again.
 */
export class ProfileCipher {
  private readonly origin: string;
  private readonly scope: string;
  private readonly iterations: number;
  /** Salt adopted from the stored payload, or generated on first write. */
  private salt: Uint8Array | null = null;
  private cachedKey: unknown = null;
  private cachedKeyId = '';

  constructor(context: SealContext, options: CipherOptions = {}) {
    this.origin = context.origin || 'unknown';
    this.scope = context.scope ?? 'profile';
    this.iterations = options.iterations ?? PBKDF2_ITERATIONS;
  }

  /** `aes-gcm` when Web Crypto is usable, otherwise the obfuscation fallback. */
  get mode(): SealMode {
    return subtleCrypto() ? 'aes-gcm' : 'obfuscated';
  }

  /** Encrypts `text` and returns the JSON envelope that goes into storage. */
  async seal(text: string): Promise<string> {
    const plain = encoder.encode(text);
    const iv = randomBytes(IV_BYTES);
    if (this.mode === 'aes-gcm') {
      const subtle = subtleCrypto();
      if (!subtle) throw new Error('crypto.subtle disappeared mid-write');
      const salt = this.ensureSalt();
      const key = await this.deriveKey(salt, this.iterations);
      const cipherText = new Uint8Array(
        await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: this.aad() }, key, plain)
      );
      const envelope: SealedEnvelope = {
        t: SEALED_TAG,
        alg: 'AES-GCM',
        kdf: 'PBKDF2-SHA-256',
        iter: this.iterations,
        salt: toBase64(salt),
        iv: toBase64(iv),
        ct: toBase64(cipherText)
      };
      return JSON.stringify(envelope);
    }

    const salt = this.ensureSalt();
    const stream = keystream(this.fallbackSeed(salt, iv), plain.length);
    const cipherText = xorBytes(plain, stream);
    const envelope: SealedEnvelope = {
      t: SEALED_TAG,
      alg: 'XOR-FNV',
      kdf: 'FNV-1A',
      iter: 1,
      salt: toBase64(salt),
      iv: toBase64(iv),
      ct: toBase64(cipherText),
      mac: integrityTag(concat(this.aad(), salt, iv, plain))
    };
    return JSON.stringify(envelope);
  }

  /** Decrypts a stored envelope. Never throws; bad input fails closed. */
  async open(payload: string): Promise<OpenOutcome> {
    const envelope = parseEnvelope(payload);
    if (!envelope) return { ok: false, reason: 'format' };
    const salt = fromBase64(envelope.salt);
    const iv = fromBase64(envelope.iv);
    const data = fromBase64(envelope.ct);
    if (!salt || salt.length < 8 || !iv || data === null) return { ok: false, reason: 'format' };

    if (envelope.alg === 'AES-GCM') {
      const subtle = subtleCrypto();
      if (!subtle) return { ok: false, reason: 'unsupported' };
      if (iv.length !== IV_BYTES) return { ok: false, reason: 'format' };
      try {
        const key = await this.deriveKey(salt, envelope.iter);
        const plain = new Uint8Array(
          await subtle.decrypt(
            { name: 'AES-GCM', iv, additionalData: this.aad() },
            key,
            data
          )
        );
        // Remember the salt so the next save reuses the already derived key.
        this.salt = salt;
        return { ok: true, text: decoder.decode(plain), mode: 'aes-gcm' };
      } catch {
        return { ok: false, reason: 'tampered' };
      }
    }

    if (envelope.alg === 'XOR-FNV') {
      if (iv.length !== IV_BYTES || typeof envelope.mac !== 'string') {
        return { ok: false, reason: 'format' };
      }
      const plain = xorBytes(data, keystream(this.fallbackSeed(salt, iv), data.length));
      const expected = integrityTag(concat(this.aad(), salt, iv, plain));
      if (!timingSafeEqual(expected, envelope.mac)) return { ok: false, reason: 'tampered' };
      return { ok: true, text: decoder.decode(plain), mode: 'obfuscated' };
    }

    return { ok: false, reason: 'format' };
  }

  private ensureSalt(): Uint8Array {
    if (!this.salt) this.salt = randomBytes(SALT_BYTES);
    return this.salt;
  }

  /** Origin + slot material, bound into the key and the GCM AAD. */
  private keyMaterial(): Uint8Array {
    return encoder.encode(`${APP_SECRET}\u0000${this.origin}\u0000${this.scope}`);
  }

  private aad(): Uint8Array {
    return encoder.encode(`${AAD_PREFIX}\u0000${this.origin}\u0000${this.scope}`);
  }

  private fallbackSeed(salt: Uint8Array, iv: Uint8Array): number {
    return fnv1a32(concat(this.keyMaterial(), salt, iv));
  }

  private async deriveKey(salt: Uint8Array, iterations: number): Promise<unknown> {
    const subtle = subtleCrypto();
    if (!subtle) throw new Error('crypto.subtle unavailable');
    const id = `${toBase64(salt)}:${iterations}`;
    if (this.cachedKey && this.cachedKeyId === id) return this.cachedKey;
    const baseKey = await subtle.importKey('raw', this.keyMaterial(), { name: 'PBKDF2' }, false, [
      'deriveKey'
    ]);
    const key = await subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    this.cachedKey = key;
    this.cachedKeyId = id;
    return key;
  }
}
