/**
 * Client-side idempotency state store for captain creation.
 *
 * Framework-agnostic: no Firebase imports, so it can be unit-tested in Node
 * without a browser environment.
 *
 * One idempotency key is generated per captain creation attempt and preserved
 * across retries after network errors or uncertain responses. The same key is
 * reused only for the exact same validated payload. A genuinely new captain
 * creation (different payload) gets a new key. The stored key is cleared only
 * after provisioning is confirmed complete or the user explicitly abandons the
 * attempt.
 *
 * The pending key and payload hash are persisted in sessionStorage so the
 * attempt survives a page reload in the same browser tab. Only the opaque key
 * and the SHA-256 payload hash are stored — never captain name, email, phone,
 * password, or any other PII.
 *
 * When sessionStorage is unavailable or blocked, an in-memory fallback is used
 * for the current tab session only. The fallback is never a source of fake
 * captain IDs — it only holds the opaque idempotency key and payload hash.
 *
 * Web Crypto API (crypto.subtle.digest, crypto.randomUUID) is required for
 * SHA-256 payload hashing and secure key generation. If either is unavailable
 * or fails, the store throws IdempotencyCryptoError and performs NO side
 * effects: no new key is created, no existing key/hash is cleared, no server
 * callable is invoked, and no local captain is created. The caller may retry
 * once the crypto mechanism becomes available again.
 */
const IDEMPOTENCY_SESSION_KEY = 'elbatal_captain_create_pending';

// Fallback in-memory state used only when sessionStorage is unavailable or
// blocked (e.g. private mode with storage disabled).
let fallbackPendingKey: string | null = null;
let fallbackPendingHash: string | null = null;

export interface PendingIdempotencyState {
  key: string;
  payloadHash: string;
}

/**
 * Error thrown when the Web Crypto API is unavailable or a digest/key-generation
 * operation fails. The caller must treat this as a hard stop: no key creation,
 * no key clearing, no server call, no local captain. Safe to retry when the
 * crypto mechanism returns.
 */
export class IdempotencyCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdempotencyCryptoError';
  }
}

/**
 * Guards that Web Crypto digest (SHA-256) is available. Throws IdempotencyCryptoError
 * otherwise — never falls back to an insecure or fake implementation.
 */
function requireWebCrypto(): void {
  if (
    typeof crypto === 'undefined' ||
    !crypto.subtle ||
    typeof crypto.subtle.digest !== 'function'
  ) {
    throw new IdempotencyCryptoError(
      'Web Crypto API (crypto.subtle.digest) غير متاح في هذا المتصفح/البيئة. لا يمكن حساب بصمة SHA-256 للحمولة.'
    );
  }
}

/**
 * Guards that a cryptographically secure random source (crypto.randomUUID) is
 * available. Throws IdempotencyCryptoError otherwise — never falls back to
 * Math.random or any predictable generator.
 */
function requireSecureRandom(): void {
  if (typeof crypto === 'undefined' || typeof crypto.randomUUID !== 'function') {
    throw new IdempotencyCryptoError(
      'مصدر العشوائية الآمن (crypto.randomUUID) غير متاح. لا يمكن إنشاء مفتاح منع تكرار موثوق.'
    );
  }
}

import type { Captain } from '../types/index.ts';

export function generateClientIdempotencyKey(): string {
  requireSecureRandom();
  return crypto.randomUUID();
}

/**
 * Computes a SHA-256 digest of the validated create-payload.
 *
 * Uses the browser Web Crypto API so the result is an opaque digest — no PII
 * (name, email, phone, etc.) is stored directly in sessionStorage.
 *
 * Throws IdempotencyCryptoError if crypto.subtle is unavailable or the digest
 * operation fails. Performs no side effects on failure.
 */
export async function computeCreatePayloadHash(data: Omit<Captain, 'id'>): Promise<string> {
  requireWebCrypto();
  const payload = {
    name: data.name,
    email: data.email || '',
    phone: data.phone || '',
    vehicleType: data.vehicleType || '',
    address: data.address || '',
    profileImage: data.profileImage || '',
  };
  const json = JSON.stringify(payload);
  let buf: ArrayBuffer;
  try {
    buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  } catch (cause) {
    throw new IdempotencyCryptoError(
      `فشل حساب بصمة SHA-256 للحمولة: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Reads the pending idempotency state.
 *
 * Resolution order:
 * 1. sessionStorage (if defined) — getItem() value
 * 2. Fallback in-memory (if sessionStorage getItem() returned null or sessionStorage is undefined)
 * 3. null
 */
export function readPendingIdempotency(): PendingIdempotencyState | null {
  // sessionStorage path (defined in browsers).
  if (typeof sessionStorage !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(IDEMPOTENCY_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PendingIdempotencyState>;
        if (parsed.key && parsed.payloadHash) {
          return {key: parsed.key, payloadHash: parsed.payloadHash};
        }
      } else {
        // getItem() أعاد null — تحقق من الذاكرة المؤقتة قبل إرجاع null.
        if (fallbackPendingKey && fallbackPendingHash) {
          return {key: fallbackPendingKey, payloadHash: fallbackPendingHash};
        }
        return null;
      }
    } catch {
      // بيانات تالفة أو خطأ في التخزين — انتقِل إلى الذاكرة المؤقتة أدناه.
    }
  }
  // sessionStorage غير معرّف أو غير متاح — استخدم الذاكرة المؤقتة لهذه العلامة فقط.
  if (fallbackPendingKey && fallbackPendingHash) {
    return {key: fallbackPendingKey, payloadHash: fallbackPendingHash};
  }
  return null;
}

/**
 * Writes the pending idempotency state.
 *
 * Tries sessionStorage first. If sessionStorage is undefined or setItem()
 * fails for any reason, keeps the key and payloadHash in memory only.
 */
export function writePendingIdempotency(key: string, payloadHash: string): void {
  const state: PendingIdempotencyState = {key, payloadHash};
  let stored = false;
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.setItem(IDEMPOTENCY_SESSION_KEY, JSON.stringify(state));
      stored = true;
    } catch {
      // setItem فشل لأي سبب — انتقِل إلى الذاكرة المؤقتة أدناه.
    }
  }
  if (!stored) {
    // sessionStorage غير معرّف أو setItem فشل — احتفظ بالمفتاح والهاش في الذاكرة فقط.
    fallbackPendingKey = key;
    fallbackPendingHash = payloadHash;
  }
}

/**
 * Clears the pending idempotency state from both sessionStorage and memory.
 * Called on confirmed provisioning success or explicit abandonment.
 */
export function clearPendingIdempotency(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(IDEMPOTENCY_SESSION_KEY);
    }
  } catch {
    // Ignore — storage may be unavailable or blocked.
  }
  fallbackPendingKey = null;
  fallbackPendingHash = null;
}
