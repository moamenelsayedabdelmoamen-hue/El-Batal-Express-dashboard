import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  serverTimestamp,
} from 'firebase/firestore';
import { sendPasswordResetEmail } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { db, auth, isFirebaseConfigured, functions, handleFirestoreError, OperationType } from '../firebase/config';
import { COLLECTIONS } from './collections';
import { Captain, CaptainStatus } from '../types';
import { extractCoordinates } from '../utils/geoUtils';

let localCaptainsCache: Captain[] = [];

/**
 * Client-side idempotency state for captain creation.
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
 */
import {
  generateClientIdempotencyKey,
  computeCreatePayloadHash,
  readPendingIdempotency,
  writePendingIdempotency,
  clearPendingIdempotency,
  IdempotencyCryptoError,
} from './captainIdempotencyStore.js';

function formatFirestoreDate(val: any): string {
  if (!val) return '';
  if (typeof val?.toDate === 'function') {
    return val.toDate().toISOString();
  }
  if (typeof val === 'object' && typeof val.seconds === 'number') {
    return new Date(val.seconds * 1000).toISOString();
  }
  return String(val);
}

function isLocalDeviceUri(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  const lower = val.trim().toLowerCase();
  return (
    lower.startsWith('content://') ||
    lower.startsWith('file://') ||
    lower.startsWith('android.resource://')
  );
}

function pickFirstValidImage(candidates: unknown[]): string {
  for (const item of candidates) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed && !isLocalDeviceUri(trimmed)) {
        return trimmed;
      }
    }
  }
  return '';
}

// حقول كلمات السر المحتملة في مستندات Firestore القديمة. تُحذف من أي كائن خام يُعرض في اللوحة,
// ولا تُكتب أبدًا عند إنشاء أو تعديل كابتن عبر لوحة التحكم (كلمات السر تدار عبر Firebase Auth فقط).
const CAPTAIN_PASSWORD_FIELDS = ['password', 'captainPassword', 'userPassword', 'pass', 'pin'];

function sanitizeRaw(data: Record<string, any>): Record<string, any> {
  const cleaned: Record<string, any> = { ...data };
  CAPTAIN_PASSWORD_FIELDS.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(cleaned, key)) {
      delete cleaned[key];
    }
  });
  return cleaned;
}

function mapDocToCaptain(id: string, data: Record<string, any>): Captain {
  const profileImage = pickFirstValidImage([
    data.captainPhotoUrl,
    data.personalImage,
    data.profileImagePath,
    data.profile_image_path,
    data.profileImage,
    data.profile_image,
    data.profileImageUrl,
    data.profile_image_url,
    data.photoURL,
    data.photoUrl,
    data.photo_url,
    data.avatarUri,
    data.avatar_uri,
    data.avatarUrl,
    data.avatar_url,
    data.avatar,
    data.image,
    data.imageUrl,
    data.image_url,
    data.personalPhoto,
    data.personal_photo,
    data.captainImage,
    data.captain_image,
    data.driverImage,
    data.driver_image,
    data.photo,
    data.picture,
    data.userImage,
    data.profile?.profileImagePath,
    data.profile?.photoURL,
    data.profile?.photoUrl,
  ]);

  const email =
    data.email ||
    data.captainEmail ||
    data.userEmail ||
    data.contactEmail ||
    '';

  const rawStatus = (data.status as CaptainStatus) || (data.isOnline ? 'online' : 'offline');

  // Determine whether captain is allowed to receive orders
  let canReceiveOrders = true;
  if (typeof data.canReceiveOrders === 'boolean') {
    canReceiveOrders = data.canReceiveOrders;
  } else if (typeof data.isReceivingOrders === 'boolean') {
    canReceiveOrders = data.isReceivingOrders;
  } else if (typeof data.receiveOrders === 'boolean') {
    canReceiveOrders = data.receiveOrders;
  } else if (data.isBlocked === true || data.isSuspended === true || data.orderReceptionDisabled === true) {
    canReceiveOrders = false;
  }

  const createdAt = formatFirestoreDate(data.createdAt) || new Date().toISOString();
  const updatedAt = formatFirestoreDate(data.updatedAt) || createdAt;
  const statusUpdatedAt =
    formatFirestoreDate(data.statusUpdatedAt || data.lastStatusUpdate || data.updatedAt || data.createdAt) ||
    createdAt;

  const coords = extractCoordinates(data);

  return {
    id,
    name: data.name || data.fullName || data.displayName || 'كابتن بدون اسم',
    phone: data.phone || data.phoneNumber || data.mobile || '—',
    email: email || '—',
    profileImage,
    photoURL: profileImage,
    status: rawStatus,
    isOnline: Boolean(data.isOnline ?? rawStatus === 'online'),
    canReceiveOrders,
    ordersCount:
      typeof data.totalOrdersCount === 'number'
        ? data.totalOrdersCount
        : typeof data.ordersCount === 'number'
        ? data.ordersCount
        : typeof data.totalDeliveries === 'number'
        ? data.totalDeliveries
        : typeof data.completedOrders === 'number'
        ? data.completedOrders
        : 0,
    totalOrdersCount: Number.isFinite(Number(data.totalOrdersCount)) ? Number(data.totalOrdersCount) : undefined,
    walletBalance: data.walletBalance !== undefined && data.walletBalance !== null && Number.isFinite(Number(data.walletBalance)) ? Number(data.walletBalance) : undefined,
    rating: typeof data.rating === 'number' ? data.rating : 5.0,
    createdAt,
    updatedAt,
    statusUpdatedAt,
    vehicleType: data.vehicleType || data.vehicle || 'دراجة نارية',
    location: data.location || data.coordinates || data.coords,
    coords,
    lastLocationUpdate: data.lastLocationUpdate || data.lastUpdate || data.updatedAt,
    raw: sanitizeRaw(data),
  };
}

export const CaptainService = {
  subscribeAll(
    onUpdate: (captains: Captain[]) => void,
    onError?: (error: unknown) => void
  ): () => void {
    if (!isFirebaseConfigured) {
      onUpdate(localCaptainsCache);
      return () => undefined;
    }
    return onSnapshot(
      collection(db, COLLECTIONS.CAPTAINS),
      (snapshot) => {
        const list = snapshot.docs.map((docSnap) => mapDocToCaptain(docSnap.id, docSnap.data()));
        list.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
        localCaptainsCache = list;
        onUpdate(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, COLLECTIONS.CAPTAINS);
        onError?.(error);
      }
    );
  },

  async getAll(): Promise<{ data: Captain[]; isLive: boolean }> {
    if (!isFirebaseConfigured) {
      return { data: localCaptainsCache, isLive: false };
    }

    try {
      const snapshot = await getDocs(collection(db, COLLECTIONS.CAPTAINS));

      if (snapshot.empty) {
        localCaptainsCache = [];
        return { data: [], isLive: true };
      }

      const list: Captain[] = [];
      snapshot.forEach((docSnap) => {
        list.push(mapDocToCaptain(docSnap.id, docSnap.data()));
      });

      list.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      localCaptainsCache = list;
      return { data: list, isLive: true };
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, COLLECTIONS.CAPTAINS);
      return { data: localCaptainsCache, isLive: false };
    }
  },

  async updateStatus(id: string, status: CaptainStatus): Promise<void> {
    const nowIso = new Date().toISOString();
    localCaptainsCache = localCaptainsCache.map((c) =>
      c.id === id ? { ...c, status, isOnline: status === 'online', statusUpdatedAt: nowIso } : c
    );

    if (isFirebaseConfigured) {
      try {
        const docRef = doc(db, COLLECTIONS.CAPTAINS, id);
        await updateDoc(docRef, {
          status,
          isOnline: status === 'online',
          statusUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `${COLLECTIONS.CAPTAINS}/${id}`);
      }
    }
  },

  async toggleOrderReception(id: string, canReceiveOrders: boolean): Promise<void> {
    const nowIso = new Date().toISOString();
    const newStatus: CaptainStatus = canReceiveOrders ? 'online' : 'offline';

    localCaptainsCache = localCaptainsCache.map((c) =>
      c.id === id
        ? {
            ...c,
            canReceiveOrders,
            status: newStatus,
            isOnline: canReceiveOrders,
            statusUpdatedAt: nowIso,
          }
        : c
    );

    if (isFirebaseConfigured) {
      try {
        const docRef = doc(db, COLLECTIONS.CAPTAINS, id);
        await updateDoc(docRef, {
          canReceiveOrders,
          isReceivingOrders: canReceiveOrders,
          receiveOrders: canReceiveOrders,
          isBlocked: !canReceiveOrders,
          status: newStatus,
          isOnline: canReceiveOrders,
          statusUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `${COLLECTIONS.CAPTAINS}/${id}`);
        throw error;
      }
    }
  },

  async updatePassword(id: string): Promise<void> {
    const nowIso = new Date().toISOString();
    localCaptainsCache = localCaptainsCache.map((c) =>
      c.id === id ? { ...c, updatedAt: nowIso } : c
    );

    if (isFirebaseConfigured && auth) {
      try {
        const captain = localCaptainsCache.find((c) => c.id === id);
        const email = captain?.email;
        if (!email || email === '—') {
          throw new Error('لا يوجد بريد إلكتروني مسجل للكابتن لإعادة تعيين كلمة السر');
        }

        // لا تُخزّن لوحة التحكم كلمات سر الكباتن في Firestore تحت أي ظرف.
        // إعادة التعيين تتم عبر Firebase Auth: يُرسل رابط إلى بريد الكابتن المسجّل،
        // يفتح الكابتن الرابط ويحدّد كلمة سر جديدة بنفسه.
        await sendPasswordResetEmail(auth, email);
      } catch (error) {
        console.error('فشل إرسال رابط إعادة تعيين كلمة سر الكابتن:', error);
        throw error;
      }
    }
  },

  async updateCaptain(id: string, updates: Partial<Captain>): Promise<void> {
    const nowIso = new Date().toISOString();
    localCaptainsCache = localCaptainsCache.map((c) =>
      c.id === id ? { ...c, ...updates, updatedAt: nowIso } : c
    );

    if (isFirebaseConfigured) {
      try {
        const docRef = doc(db, COLLECTIONS.CAPTAINS, id);
        const payload: Record<string, any> = {
          updatedAt: serverTimestamp(),
        };

        if (updates.name !== undefined) payload.name = updates.name;
        if (updates.phone !== undefined) payload.phone = updates.phone;
        if (updates.email !== undefined) payload.email = updates.email;
        if (updates.vehicleType !== undefined) payload.vehicleType = updates.vehicleType;
        if (updates.profileImage !== undefined) {
          payload.profileImage = updates.profileImage;
          payload.photoURL = updates.profileImage;
          payload.profileImagePath = updates.profileImage;
        }
        if (updates.status !== undefined) {
          payload.status = updates.status;
          payload.isOnline = updates.status === 'online';
          payload.statusUpdatedAt = serverTimestamp();
        }
        if (updates.canReceiveOrders !== undefined) {
          payload.canReceiveOrders = updates.canReceiveOrders;
          payload.isReceivingOrders = updates.canReceiveOrders;
          payload.receiveOrders = updates.canReceiveOrders;
          payload.isBlocked = !updates.canReceiveOrders;
          payload.statusUpdatedAt = serverTimestamp();
        }

        await updateDoc(docRef, payload);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `${COLLECTIONS.CAPTAINS}/${id}`);
        throw error;
      }
    }
  },

  async create(data: Omit<Captain, 'id'>): Promise<Captain> {
    const nowIso = new Date().toISOString();

    // Fail closed: Firebase is configured but the Functions instance is
    // unavailable. Do not silently fall back to local-only creation in a
    // configured production environment.
    if (isFirebaseConfigured && !functions) {
      throw new Error('دالة Firebase للتحكم (Functions) غير متوفرة.');
    }

    // Local-only fallback when Firebase is not configured at all: no Auth,
    // no Firestore, just a local-cache entry with a client-generated ID.
    if (!isFirebaseConfigured) {
      const newId = `capt_${Date.now()}`;
      const canReceive = data.canReceiveOrders !== undefined ? data.canReceiveOrders : data.status !== 'offline';

      const newCaptain: Captain = {
        ...data,
        id: newId,
        canReceiveOrders: canReceive,
        createdAt: nowIso,
        updatedAt: nowIso,
        statusUpdatedAt: nowIso,
      };

      localCaptainsCache = [newCaptain, ...localCaptainsCache];
      return newCaptain;
    }

    // Firebase is configured and functions is available. Use client-side
    // idempotency: reuse the same key across retries for the same payload;
    // generate a new key only for a genuinely different payload.
    //
    // computeCreatePayloadHash requires Web Crypto (SHA-256). If it throws
    // IdempotencyCryptoError we must NOT generate a new key, NOT clear any
    // existing key/hash, NOT call the server callable, and NOT create a local
    // captain. The error propagates with a clear message and the user may retry
    // once the crypto mechanism is available again.
    let payloadHash: string;
    try {
      payloadHash = await computeCreatePayloadHash(data);
    } catch (error) {
      if (error instanceof IdempotencyCryptoError) {
        throw error;
      }
      throw new IdempotencyCryptoError(
        `فشل حساب بصمة طلب إنشاء الكابتن: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const pending = readPendingIdempotency();
    let idempotencyKey: string | null = null;
    if (pending && pending.payloadHash === payloadHash) {
      // Same payload as the pending attempt — reuse the existing key so a retry
      // after a network error or uncertain response hits the same operation.
      idempotencyKey = pending.key;
    } else {
      // No pending attempt, or a different payload — start a new key.
      idempotencyKey = generateClientIdempotencyKey();
      writePendingIdempotency(idempotencyKey, payloadHash);
    }

    if (!idempotencyKey) {
      throw new Error('تعذر إنشاء مفتاح منع التكرار لإنشاء الكابتن.');
    }

    try {
      const adminCreateCaptain = httpsCallable(functions, 'adminCreateCaptain');
      const result = await adminCreateCaptain({
        name: data.name,
        email: data.email || '',
        phone: data.phone || '',
        vehicleType: data.vehicleType || '',
        address: data.address || '',
        profileImage: data.profileImage || '',
        idempotencyKey,
      });

      const captainData = result.data as {
        captainUid?: string;
        captainId?: string;
        provisioningStatus?: string;
        isApproved?: boolean;
        emailVerified?: boolean;
        canReceiveOrders?: boolean;
        email?: string;
        isReplay?: boolean;
      };

      // Never invent a local captain ID as a substitute for the Auth UID.
      const captainId = captainData?.captainUid || captainData?.captainId;
      if (!captainId) {
        throw new Error('لم يتم استلام معرف الكابتن من الخادم.');
      }

      // Provisioning confirmed complete — clear the pending idempotency key.
      clearPendingIdempotency();

      const newCaptain: Captain = {
        id: captainId,
        name: data.name,
        phone: data.phone || '—',
        email: data.email || '—',
        profileImage: data.profileImage || '',
        photoURL: data.profileImage || '',
        status: 'pending' as CaptainStatus,
        accountStatus: 'pending',
        isApproved: false,
        emailVerified: false,
        canReceiveOrders: false,
        ordersCount: 0,
        totalOrdersCount: 0,
        rating: 5.0,
        vehicleType: data.vehicleType || 'دراجة نارية',
        address: data.address || '',
        createdAt: nowIso,
        updatedAt: nowIso,
        statusUpdatedAt: nowIso,
        raw: {},
      };

      localCaptainsCache = [newCaptain, ...localCaptainsCache];
      return newCaptain;
    } catch (error) {
      // Keep the pending idempotency key so a retry after a network error or
      // uncertain response reuses the same operation.
      handleFirestoreError(error, OperationType.CREATE, COLLECTIONS.CAPTAINS);
      throw error;
    }
  },

  async delete(id: string): Promise<void> {
    localCaptainsCache = localCaptainsCache.filter((c) => c.id !== id);

    if (isFirebaseConfigured) {
      try {
        const docRef = doc(db, COLLECTIONS.CAPTAINS, id);
        await deleteDoc(docRef);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `${COLLECTIONS.CAPTAINS}/${id}`);
      }
    }
  },

  /** Clear the pending client-side idempotency key when the user abandons the attempt. */
  clearPendingIdempotencyKey(): void {
    clearPendingIdempotency();
  },
};
