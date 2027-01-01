/**
 * Mock tests for the client-side captain idempotency state machine.
 *
 * These tests exercise the sessionStorage + in-memory fallback logic in
 * captainIdempotencyStore.ts. They run in Node with no browser and no Firebase,
 * so sessionStorage is simulated (or undefined) to verify the fallback path.
 *
 * CaptainService.create() tests use esbuild.build() with an onLoad plugin that
 * rewrites Firebase import specifiers in captainService.ts to point at mock
 * .ts files written to a temp directory. This avoids vm.SourceTextModule
 * (unavailable in Node 22) and avoids bundling the real Firebase SDK.
 *
 * These are MOCK tests — they do not contact Firebase, Firestore, or any
 * production service. Actual server-side provisioning tests live in
 * functions/test/captainProvisioningService.test.mjs.
 */
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import * as esbuild from 'esbuild';
import {
  readPendingIdempotency,
  writePendingIdempotency,
  clearPendingIdempotency,
  generateClientIdempotencyKey,
  computeCreatePayloadHash,
  IdempotencyCryptoError,
} from '../src/services/captainIdempotencyStore.ts';

const DASHBOARD_DIR = resolve(process.cwd());
const SERVICES_DIR = join(DASHBOARD_DIR, 'src/services');

// ---------------------------------------------------------------------------
// Helper: install a fake sessionStorage on globalThis (for direct store tests)
// ---------------------------------------------------------------------------

function installSessionStorage(impl) {
  const original = globalThis.sessionStorage;
  if (impl) {
    const store = new Map();
    globalThis.sessionStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, v); },
      removeItem: (k) => { store.delete(k); },
    };
  } else {
    globalThis.sessionStorage = undefined;
  }
  return () => {
    globalThis.sessionStorage = original;
    clearPendingIdempotency();
  };
}

// ---------------------------------------------------------------------------
// Helper: mock Web Crypto availability on globalThis
// ---------------------------------------------------------------------------

function installCryptoFailure(mode) {
  const originalCrypto = globalThis.crypto;
  let originalSubtle;
  let originalRandomUUID;
  if (originalCrypto) {
    originalSubtle = originalCrypto.subtle;
    originalRandomUUID = originalCrypto.randomUUID;
  }

  let replacement;
  if (mode === 'no-subtle') {
    replacement = {
      randomUUID: originalRandomUUID ? originalRandomUUID.bind(originalCrypto) : undefined,
    };
  } else if (mode === 'digest-throws') {
    replacement = {
      randomUUID: originalRandomUUID ? originalRandomUUID.bind(originalCrypto) : undefined,
      subtle: {
        ...originalSubtle,
        digest: () => {
          throw new DOMException('The operation is insecure.', 'NotAllowedError');
        },
      },
    };
  } else if (mode === 'no-crypto') {
    replacement = undefined;
  }

  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    enumerable: true,
    get: () => replacement,
    set: () => {},
  });
  return () => {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      enumerable: true,
      get: () => originalCrypto,
      set: () => {},
    });
    clearPendingIdempotency();
  };
}

function installCryptoRandomUUIDMissing() {
  const originalCrypto = globalThis.crypto;
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    enumerable: true,
    get: () => ({
      ...originalCrypto,
      randomUUID: undefined,
    }),
    set: () => {},
  });
  return () => {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      enumerable: true,
      get: () => originalCrypto,
      set: () => {},
    });
  };
}

// ---------------------------------------------------------------------------
// Helper: load CaptainService with mocked Firebase dependencies using esbuild
// ---------------------------------------------------------------------------

async function loadCaptainServiceWithMocks(options = {}) {
  const captainServicePath = join(SERVICES_DIR, 'captainService.ts');
  const httpsCallableShouldSucceed = options.httpsCallableShouldSucceed || false;
  const mockCaptainUid = options.captainUid || 'test_uid_12345';

  // Shared mutable mock state accessible from both the bundle and the test
  // via globalThis. Allows toggling success between phases without reloading.
  globalThis.__mockState = {
    callableCreateCount: 0,
    callableInvokeCount: 0,
    lastCallableName: null,
    lastRequest: null,
    shouldSucceed: httpsCallableShouldSucceed,
    captainUid: mockCaptainUid,
  };

  // Create mock source files in a temp dir so esbuild can resolve them via
  // absolute paths.
  const mockDir = mkdtempSync(join(tmpdir(), 'captain-mock-'));

  function writeMock(filename, source) {
    const path = join(mockDir, filename);
    writeFileSync(path, source);
    return path;
  }

  const mockPaths = {
    'firebase/functions': writeMock('firebase_functions.ts', `
export function httpsCallable(functions: any, name: string) {
  const state = globalThis.__mockState;
  state.callableCreateCount++;
  state.lastCallableName = name;
  return async (data: any) => {
    state.callableInvokeCount++;
    state.lastRequest = data;
    if (!state.shouldSucceed) {
      throw new Error('httpsCallable mock invoked when it should not be');
    }
    return { data: { captainUid: state.captainUid } };
  };
}
`),
    '../firebase/config': writeMock('firebase_config.ts', `
export const isFirebaseConfigured = true;
export const functions = {};
export const auth = null;
export const db = null;
export const handleFirestoreError = () => {};
export const OperationType = { CREATE: 'create', LIST: 'list', UPDATE: 'update', DELETE: 'delete' };
`),
    'firebase/firestore': writeMock('firebase_firestore.ts', `
export const collection = () => ({});
export const doc = () => ({});
export const getDocs = async () => ({ empty: true, docs: [] });
export const onSnapshot = () => () => {};
export const updateDoc = async () => {};
export const deleteDoc = async () => {};
export const query = () => ({});
export const orderBy = () => {};
export const serverTimestamp = () => ({});
`),
    'firebase/auth': writeMock('firebase_auth.ts', `export const sendPasswordResetEmail = async () => {};`),
    './collections': writeMock('collections.ts', `export const COLLECTIONS = { CAPTAINS: 'captains' };`),
    '../utils/geoUtils': writeMock('geoUtils.ts', `export const extractCoordinates = () => ({ lat: 0, lng: 0 });`),
    '../types': writeMock('types.ts', `
export type CaptainStatus = 'online' | 'offline' | 'busy' | 'available' | 'pending' | 'approved' | 'rejected' | 'suspended' | 'blocked';
export interface Captain {
  id: string;
  name: string;
  phone: string;
  email?: string;
  profileImage?: string;
  photoURL?: string;
  status: CaptainStatus;
  accountStatus?: string;
  isApproved?: boolean;
  emailVerified?: boolean;
  address?: string;
  vehicleType?: string;
  canReceiveOrders?: boolean;
  ordersCount: number;
  rating: number;
  createdAt?: any;
  updatedAt?: any;
  statusUpdatedAt?: any;
  location?: any;
  coords?: { lat: number; lng: number } | null;
  raw?: Record<string, any>;
};
`),
    '../types/index.ts': writeMock('types_index.ts', `
export type CaptainStatus = 'online' | 'offline' | 'busy' | 'available' | 'pending' | 'approved' | 'rejected' | 'suspended' | 'blocked';
export interface Captain {
  id: string;
  name: string;
  phone: string;
  email?: string;
  profileImage?: string;
  photoURL?: string;
  status: CaptainStatus;
  accountStatus?: string;
  isApproved?: boolean;
  emailVerified?: boolean;
  address?: string;
  vehicleType?: string;
  canReceiveOrders?: boolean;
  ordersCount: number;
  rating: number;
  createdAt?: any;
  updatedAt?: any;
  statusUpdatedAt?: any;
  location?: any;
  coords?: { lat: number; lng: number } | null;
  raw?: Record<string, any>;
};
`),
  };

  // Build a rewrite map from original import specifier -> mock file path.
  const rewriteRules = Object.entries(mockPaths).map(([specifier, mockPath]) => [
    new RegExp(`from ['"]${specifier.replace(/[.+?^${}()|[\]\\]/g, '\\$&')}['"]`),
    `from '${mockPath}'`,
  ]) as [RegExp, string][];

  const result = await esbuild.build({
    entryPoints: [captainServicePath],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    define: {
      'import.meta.env': '{}',
    },
    plugins: [
      {
        name: 'captain-mocks',
        setup(build) {
          build.onLoad({ filter: /captainService\.ts$/ }, async (args) => {
            let source = readFileSync(args.path, 'utf8');
            for (const [regex, replacement] of rewriteRules) {
              source = source.replace(regex, replacement);
            }
            return { contents: source, loader: 'ts' };
          });
        },
      },
    ],
  });

  const bundleCode = result.outputFiles[0].contents;
  // مجلد فريد لكل تحميل حتى لا تُعيد Node.js وحدة ESM مخبّأة من استدعاء سابق.
  const outDir = mkdtempSync(join(tmpdir(), 'captain-bundle-'));
  const outPath = join(outDir, 'bundle.mjs');
  writeFileSync(outPath, bundleCode);

  const mod = await import(`file://${outPath}`);
  const captainService = mod.CaptainService;

  if (!captainService || typeof captainService.create !== 'function') {
    throw new Error('CaptainService.create is not a function after bundle load');
  }

  return {
    create: captainService.create.bind(captainService),
    mockState: () => globalThis.__mockState,
  };
}

// ---------------------------------------------------------------------------
// generateClientIdempotencyKey
// ---------------------------------------------------------------------------

describe('generateClientIdempotencyKey', () => {
  it('returns a non-empty string', () => {
    const key = generateClientIdempotencyKey();
    assert.strictEqual(typeof key, 'string');
    assert.ok(key.length > 0);
  });

  it('returns unique keys on consecutive calls', () => {
    const a = generateClientIdempotencyKey();
    const b = generateClientIdempotencyKey();
    assert.notStrictEqual(a, b);
  });
});

// ---------------------------------------------------------------------------
// computeCreatePayloadHash
// ---------------------------------------------------------------------------

describe('computeCreatePayloadHash', () => {
  const payload = {
    name: 'أحمد محمد',
    email: 'ahmed@example.com',
    phone: '+201000000000',
    vehicleType: 'دراجة نارية',
    address: 'القاهرة، مصر',
    profileImage: '',
  };

  it('produces a stable hash for the same payload', async () => {
    const h1 = await computeCreatePayloadHash(payload);
    const h2 = await computeCreatePayloadHash(payload);
    assert.strictEqual(h1, h2);
  });

  it('produces a different hash for a different payload', async () => {
    const h1 = await computeCreatePayloadHash(payload);
    const h2 = await computeCreatePayloadHash({...payload, name: 'محمد علي'});
    assert.notStrictEqual(h1, h2);
  });

  it('does not include the captain id in the hash', async () => {
    const h1 = await computeCreatePayloadHash({...payload, id: 'capt_123'});
    const h2 = await computeCreatePayloadHash({...payload, id: 'capt_456'});
    assert.strictEqual(h1, h2);
  });

  it('does not store PII directly — the hash is opaque SHA-256 hex', async () => {
    const hash = await computeCreatePayloadHash(payload);
    assert.strictEqual(hash.length, 64);
    assert.ok(/^[0-9a-f]{64}$/.test(hash));
    assert.ok(!hash.includes('أحمد محمد'));
    assert.ok(!hash.includes('ahmed@example.com'));
    assert.ok(!hash.includes('+201000000000'));
  });
});

// ---------------------------------------------------------------------------
// writePendingIdempotency + readPendingIdempotency (sessionStorage available)
// ---------------------------------------------------------------------------

describe('sessionStorage available', () => {
  it('writes and reads back the same key and hash', () => {
    const cleanup = installSessionStorage(true);
    writePendingIdempotency('key_abc', 'hash_xyz');
    const state = readPendingIdempotency();
    assert.ok(state);
    assert.strictEqual(state.key, 'key_abc');
    assert.strictEqual(state.payloadHash, 'hash_xyz');
    cleanup();
  });

  it('returns null when nothing was written', () => {
    const cleanup = installSessionStorage(true);
    assert.strictEqual(readPendingIdempotency(), null);
    cleanup();
  });

  it('overwrites the previous state on re-write', () => {
    const cleanup = installSessionStorage(true);
    writePendingIdempotency('key_1', 'hash_1');
    writePendingIdempotency('key_2', 'hash_2');
    const state = readPendingIdempotency();
    assert.ok(state);
    assert.strictEqual(state.key, 'key_2');
    assert.strictEqual(state.payloadHash, 'hash_2');
    cleanup();
  });
});

// ---------------------------------------------------------------------------
// writePendingIdempotency + readPendingIdempotency (sessionStorage undefined)
// ---------------------------------------------------------------------------

describe('sessionStorage undefined (fallback memory)', () => {
  it('writes to fallback memory when sessionStorage is undefined', () => {
    const cleanup = installSessionStorage(undefined);
    writePendingIdempotency('fallback_key', 'fallback_hash');
    const state = readPendingIdempotency();
    assert.ok(state);
    assert.strictEqual(state.key, 'fallback_key');
    assert.strictEqual(state.payloadHash, 'fallback_hash');
    cleanup();
  });

  it('returns null when sessionStorage is undefined and fallback is empty', () => {
    const cleanup = installSessionStorage(undefined);
    clearPendingIdempotency();
    assert.strictEqual(readPendingIdempotency(), null);
    cleanup();
  });

  it('getItem() null + fallback present → returns fallback', () => {
    const cleanup = installSessionStorage(undefined);
    writePendingIdempotency('stored_key', 'stored_hash');
    const state = readPendingIdempotency();
    assert.ok(state);
    assert.strictEqual(state.key, 'stored_key');
    assert.strictEqual(state.payloadHash, 'stored_hash');
    cleanup();
  });
});

// ---------------------------------------------------------------------------
// clearPendingIdempotency
// ---------------------------------------------------------------------------

describe('clearPendingIdempotency', () => {
  it('clears sessionStorage and fallback memory', () => {
    const cleanup = installSessionStorage(true);
    writePendingIdempotency('key_to_clear', 'hash_to_clear');
    clearPendingIdempotency();
    assert.strictEqual(readPendingIdempotency(), null);
    cleanup();
  });

  it('clears fallback memory when sessionStorage is undefined', () => {
    const cleanup = installSessionStorage(undefined);
    writePendingIdempotency('fallback_to_clear', 'hash_to_clear');
    clearPendingIdempotency();
    assert.strictEqual(readPendingIdempotency(), null);
    cleanup();
  });
});

// ---------------------------------------------------------------------------
// Web Crypto failure handling — computeCreatePayloadHash
// ---------------------------------------------------------------------------

describe('computeCreatePayloadHash — Web Crypto failures', () => {
  const payload = {
    name: 'أحمد محمد',
    email: 'ahmed@example.com',
    phone: '+201000000000',
    vehicleType: 'دراجة نارية',
    address: 'القاهرة، مصر',
    profileImage: '',
  };

  it('يُلقي IdempotencyCryptoError عند غياب crypto.subtle', async () => {
    const cleanup = installCryptoFailure('no-subtle');
    await assert.rejects(
      computeCreatePayloadHash(payload),
      (err) => err instanceof IdempotencyCryptoError
    );
    cleanup();
  });

  it('يُلقي IdempotencyCryptoError عند غياب كائن crypto بالكامل', async () => {
    const cleanup = installCryptoFailure('no-crypto');
    await assert.rejects(
      computeCreatePayloadHash(payload),
      (err) => err instanceof IdempotencyCryptoError
    );
    cleanup();
  });

  it('يُلقي IdempotencyCryptoError عند فشل crypto.subtle.digest', async () => {
    const cleanup = installCryptoFailure('digest-throws');
    await assert.rejects(
      computeCreatePayloadHash(payload),
      (err) => err instanceof IdempotencyCryptoError
    );
    cleanup();
  });

  it('لا تُمسح المفتاح المحفوظ عند فشل حساب البصمة', async () => {
    const cleanupSession = installSessionStorage(true);
    writePendingIdempotency('saved_key', 'saved_hash');

    const cleanupCrypto = installCryptoFailure('digest-throws');
    const promise = computeCreatePayloadHash(payload);
    await assert.rejects(
      promise,
      (err) => err instanceof IdempotencyCryptoError
    );

    const state = readPendingIdempotency();
    assert.ok(state);
    assert.strictEqual(state.key, 'saved_key');
    assert.strictEqual(state.payloadHash, 'saved_hash');

    cleanupCrypto();
    cleanupSession();
  });

  it('لا يُنشأ مفتاح بديل أثناء محاولة re-use نفسها عند فشل البصمة', async () => {
    const cleanupSession = installSessionStorage(true);
    writePendingIdempotency('saved_key', 'saved_hash');

    const cleanupCrypto = installCryptoFailure('digest-throws');
    const promise = computeCreatePayloadHash(payload);
    await assert.rejects(
      promise,
      (err) => err instanceof IdempotencyCryptoError
    );

    const state = readPendingIdempotency();
    assert.ok(state);
    assert.strictEqual(state.key, 'saved_key');

    cleanupCrypto();
    cleanupSession();
  });
});

// ---------------------------------------------------------------------------
// generateClientIdempotencyKey — secure random failures
// ---------------------------------------------------------------------------

describe('generateClientIdempotencyKey — secure random failures', () => {
  it('يُلقي IdempotencyCryptoError عند غياب crypto.randomUUID (لا Math.random fallback)', () => {
    const cleanup = installCryptoRandomUUIDMissing();
    assert.throws(
      () => generateClientIdempotencyKey(),
      (err) => err instanceof IdempotencyCryptoError
    );
    cleanup();
  });
});

// ---------------------------------------------------------------------------
// CaptainService.create() — real flow with mocked Firebase
// ---------------------------------------------------------------------------

describe('CaptainService.create() — Web Crypto failure', () => {
  const payload = {
    name: 'أحمد محمد',
    email: 'ahmed@example.com',
    phone: '+201000000000',
    vehicleType: 'دراجة نارية',
    address: 'القاهرة، مصر',
    profileImage: '',
  };

  it('يُلقى IdempotencyCryptoError، لا يُستدعى callable، المفتاح لا يتغيّر، لا Captain محلي', async () => {
    const cleanupSession = installSessionStorage(true);
    let cleanupCrypto: (() => void) | null = null;

    try {
      // Web Crypto يفشل → computeCreatePayloadHash يُلقي IdempotencyCryptoError.
      cleanupCrypto = installCryptoFailure('digest-throws');

      const svc = await loadCaptainServiceWithMocks();

      // Save a key and hash first (simulating a previous attempt).
      globalThis.sessionStorage.setItem('elbatal_captain_create_pending', JSON.stringify({
        key: 'existing_key',
        payloadHash: 'existing_hash',
      }));

      // create() must throw IdempotencyCryptoError before reaching httpsCallable.
      // Note: err.name is used instead of instanceof because the error originates
      // from the bundled module, so cross-bundle instanceof would fail.
      await assert.rejects(
        svc.create(payload),
        (err) => err.name === 'IdempotencyCryptoError'
      );

      // httpsCallable must NOT have been invoked.
      assert.strictEqual(svc.mockState().callableInvokeCount, 0,
        'httpsCallable must not be invoked when payload hash computation fails');

      // The saved key and hash must be unchanged — no new key, no clearing.
      const raw = globalThis.sessionStorage.getItem('elbatal_captain_create_pending');
      assert.ok(raw);
      const state = JSON.parse(raw);
      assert.strictEqual(state.key, 'existing_key');
      assert.strictEqual(state.payloadHash, 'existing_hash');
    } finally {
      cleanupCrypto?.();
      cleanupSession();
    }
  });
});

// ---------------------------------------------------------------------------
// CaptainService.create() — recovery after Web Crypto restored
// ---------------------------------------------------------------------------

describe('CaptainService.create() — recovery after crypto restored', () => {
  const payload = {
    name: 'كابتن تجريبي',
    email: 'recovery@example.com',
    phone: '+201000000000',
    vehicleType: 'دراجة نارية',
    address: 'القاهرة',
    profileImage: '',
  };

  it('يعيد استخدام نفس مفتاح idempotency بين الفشل والاستعادة', async () => {
    const cleanupSession = installSessionStorage(true);
    let originalCrypto: Crypto | undefined;

    try {
      // 1. احسب البصمة بينما التشفير يعمل (قبل التعطيل).
      const payloadHash = await computeCreatePayloadHash(payload);

      // 2. احفظ المفتاح والبصمة في sessionStorage (محاكاة محاولة سابقة).
      globalThis.sessionStorage.setItem('elbatal_captain_create_pending', JSON.stringify({
        key: 'recovery_key',
        payloadHash,
      }));

      // 3. حمّل CaptainService مرة واحدة مع محاكاة Firebase.
      globalThis.__mockState = {
        callableCreateCount: 0,
        callableInvokeCount: 0,
        lastCallableName: null,
        lastRequest: null,
        shouldSucceed: false,
        captainUid: 'test_uid_12345',
      };
      const svc = await loadCaptainServiceWithMocks();

      // ---- المرحلة الأولى: فشل Web Crypto ----
      // احتفظ بالمرجع الأصلي قبل التعطيل.
      originalCrypto = globalThis.crypto;

      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        enumerable: true,
        get: () => ({
          ...originalCrypto,
          subtle: {
            ...originalCrypto.subtle,
            digest: () => {
              throw new DOMException('The operation is insecure.', 'NotAllowedError');
            },
          },
        }),
        set: () => {},
      });

      // create() يجب أن يلقى IdempotencyCryptoError قبل الوصول إلى callable.
      await assert.rejects(
        svc.create(payload),
        (err) => err.name === 'IdempotencyCryptoError'
      );

      // المفتاح والبصمة لم يتغيرا بعد الفشل.
      const rawAfterFailure = globalThis.sessionStorage.getItem('elbatal_captain_create_pending');
      assert.ok(rawAfterFailure);
      const stateAfterFailure = JSON.parse(rawAfterFailure);
      assert.strictEqual(stateAfterFailure.key, 'recovery_key');
      assert.strictEqual(stateAfterFailure.payloadHash, payloadHash);

      // callable لم يُنشأ ولم يُستدعى خلال المحاولة الفاشلة (computeCreatePayloadHash يلقى
      // الخطأ قبل الوصول إلى httpsCallable في captainService.ts:s433).
      assert.strictEqual(svc.mockState().callableCreateCount, 0,
        'httpsCallable must not be created when payload hash computation fails');
      assert.strictEqual(svc.mockState().callableInvokeCount, 0,
        'httpsCallable must not be invoked when payload hash computation fails');

      // استعادة التشفير للمرحلة الثانية دون مسح التخزين.
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        enumerable: true,
        get: () => originalCrypto,
        set: () => {},
      });

      // ---- المرحلة الثانية: استعادة Web Crypto ----
      // نفس نسخة CaptainService ونفس sessionStorage دون إعادة تحميل.
      // لا تُعيد كتابة المفتاح أو البصمة داخل التخزين.

      // فعّل نجاح callable للمحاولة الثانية.
      svc.mockState().shouldSucceed = true;

      const result = await svc.create(payload);

      // العملية نجحت.
      assert.strictEqual(result.id, 'test_uid_12345');

      // الطلب أرسل اسم callable والمفتاح الأصلي recovery_key.
      assert.strictEqual(svc.mockState().lastCallableName, 'adminCreateCaptain');
      assert.strictEqual(svc.mockState().lastRequest.idempotencyKey, 'recovery_key');

      // callable نُفّذ مرة واحدة فقط خلال المحاولة الناجحة.
      assert.strictEqual(svc.mockState().callableCreateCount, 1,
        'httpsCallable must be created exactly once after recovery');
      assert.strictEqual(svc.mockState().callableInvokeCount, 1,
        'httpsCallable must be invoked exactly once after recovery');

      // النتيجة تحتوي على UID من استجابة السيرفر،不是 UID محلي وهمي.
      assert.ok(result.id.startsWith('test_uid'), 'captain id must come from server mock');

      // المفتاح المُعلّق أُزيل بعد النجاح فقط.
      const rawAfterSuccess = globalThis.sessionStorage.getItem('elbatal_captain_create_pending');
      assert.strictEqual(rawAfterSuccess, null,
        'pending idempotency key must be cleared only after successful provisioning');

    } finally {
      // استعادة التشفير إذا كان لا يزال معطلاً.
      if (originalCrypto) {
        Object.defineProperty(globalThis, 'crypto', {
          configurable: true,
          enumerable: true,
          get: () => originalCrypto,
          set: () => {},
        });
      }
      cleanupSession();
    }
  });
});
