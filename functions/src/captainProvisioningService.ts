import {
  CallableAuthContext,
  CaptainAccountStatus,
  DatabaseLike,
  DomainHttpsError,
  SentinelFactory,
} from "./types.js";
import {readString} from "./validators.js";
import {createHash, randomInt} from "node:crypto";

export interface CaptainProvisioningResult {
  success: boolean;
  captainUid: string;
  captainId: string;
  provisioningStatus: CaptainAccountStatus;
  isApproved: boolean;
  emailVerified: boolean;
  canReceiveOrders: boolean;
  isReplay: boolean;
  resetEmailRequired: boolean;
  email: string;
}

export interface AdminAuthProvider {
  getUser(uid: string): Promise<{uid: string; email: string | null; emailVerified: boolean}>;
  createUser(params: {
    uid: string;
    email: string;
    displayName: string;
    emailVerified: boolean;
    password?: string;
  }): Promise<{uid: string}>;
}

export interface ProvisioningEffects {
  now(): number;
  sentinels: SentinelFactory;
}

const ALLOWED_FIELDS = new Set([
  "name",
  "email",
  "phone",
  "vehicleType",
  "address",
  "profileImage",
  "idempotencyKey",
]);

/**
 * Server-side captain provisioning logic for adminCreateCaptain.
 *
 * Framework-agnostic: accepts DatabaseLike and AdminAuthProvider so it can be
 * unit-tested with in-memory doubles without initializing the Firebase Admin SDK.
 */
export class CaptainProvisioningServerService {
  private readonly db: DatabaseLike;
  private readonly auth: AdminAuthProvider;
  private readonly effects: ProvisioningEffects;

  constructor(db: DatabaseLike, auth: AdminAuthProvider, effects: ProvisioningEffects) {
    this.db = db;
    this.auth = auth;
    this.effects = effects;
  }

  /**
   * Authorizes the caller for this privileged operation.
   *
   * Requires an authenticated call with a verified email token AND an active
   * admins/{uid} document with an accepted admin/super_admin role. Unlike
   * evaluateVerifiedAdminAccess, this does NOT fall back to the hardcoded admin
   * email allowlist — dashboard-driven Auth provisioning is too sensitive to
   * allow an allowlisted-but-unregistered identity to create captain accounts.
   */
  private async requireActiveAdmin(
    authContext: CallableAuthContext | undefined
  ): Promise<{uid: string; email: string}> {
    const uid =
      typeof authContext?.uid === "string" ? authContext.uid.trim() : "";
    if (!uid) {
      throw new DomainHttpsError(
        "unauthenticated",
        "يجب تسجيل الدخول بحساب مسؤول."
      );
    }

    const token = authContext?.token ?? {};
    const tokenEmailVerified = token.email_verified === true;
    if (!tokenEmailVerified) {
      throw new DomainHttpsError(
        "permission-denied",
        "يجب تأكيد البريد الإلكتروني لحساب الإدارة قبل تنفيذ هذا الإجراء."
      );
    }

    const tokenEmail =
      typeof token.email === "string" ? token.email.trim().toLowerCase() : "";

    const adminSnap = await this.db.collection("admins").doc(uid).get();
    const adminData = adminSnap.data() ?? {};
    if (!adminSnap.exists) {
      throw new DomainHttpsError(
        "permission-denied",
        "لا يوجد ملف مدير نشط ومعتمد لهذا الحساب. لا يكفي البريد المدرج في قائمة المسموح بها."
      );
    }

    const docRole = readString(adminData, "role").toLowerCase();
    const docStatus = readString(adminData, "status").toLowerCase();
    const docEmailVerified = adminData.emailVerified === true;

    if (
      ["suspended", "disabled", "blocked", "banned", "rejected", "inactive"].includes(docStatus)
    ) {
      throw new DomainHttpsError(
        "permission-denied",
        "حساب الإدارة موقوف أو غير نشط حالياً ولا يملك صلاحية تنفيذ هذا الإجراء."
      );
    }

    if (docRole !== "admin" && docRole !== "super_admin") {
      throw new DomainHttpsError(
        "permission-denied",
        "الدور المسجل في ملف المدير غير مصرح له بتنفيذ هذه العملية."
      );
    }

    if (!docEmailVerified) {
      throw new DomainHttpsError(
        "permission-denied",
        "بريد مدير النظام غير مؤكد."
      );
    }

    if (docStatus !== "active" && docStatus !== "approved") {
      throw new DomainHttpsError(
        "permission-denied",
        "ملف المدير غير نشط أو غير معتمد."
      );
    }

    const adminEmail =
      typeof adminData.email === "string" ? adminData.email.trim().toLowerCase() : "";

    return {uid, email: adminEmail || tokenEmail};
  }

  async createCaptain(
    authContext: CallableAuthContext | undefined,
    data: Record<string, unknown>
  ): Promise<CaptainProvisioningResult> {
    const {uid: adminUid} = await this.requireActiveAdmin(authContext);

    // Reject password fields explicitly — passwords are never accepted from the dashboard.
    if (
      Object.prototype.hasOwnProperty.call(data, "password") ||
      Object.prototype.hasOwnProperty.call(data, "captainPassword")
    ) {
      throw new DomainHttpsError(
        "invalid-argument",
        "لا يُ accepter كلمة سر من لوحة التحكم. تُدار كلمات سر الكباتن عبر Firebase Auth فقط."
      );
    }

    // Strict allowlist of accepted input fields — reject anything unknown.
    for (const key of Object.keys(data)) {
      if (!ALLOWED_FIELDS.has(key)) {
        throw new DomainHttpsError(
          "invalid-argument",
          `حقل غير مسموح في الطلب: ${key}`
        );
      }
    }

    const idempotencyKey = readString(data, "idempotencyKey");
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
      throw new DomainHttpsError(
        "invalid-argument",
        "مفتاح منع التكرار غير صالح."
      );
    }

    const name = readString(data, "name").trim();
    if (!name || name.length > 120) {
      throw new DomainHttpsError("invalid-argument", "اسم الكابتن غير صالح.");
    }

    const email = readString(data, "email").trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) {
      throw new DomainHttpsError("invalid-argument", "البريد الإلكتروني غير صالح.");
    }

    const phone = readString(data, "phone").trim();
    if (!phone || phone.length < 8 || phone.length > 32) {
      throw new DomainHttpsError("invalid-argument", "رقم الهاتف غير صالح.");
    }

    const vehicleType = readString(data, "vehicleType");
    if (vehicleType !== undefined && vehicleType.length > 80) {
      throw new DomainHttpsError("invalid-argument", "نوع المركبة غير صالح.");
    }

    const address = readString(data, "address");
    if (address !== undefined && address.length > 300) {
      throw new DomainHttpsError("invalid-argument", "العنوان غير صالح.");
    }

    const profileImage = readString(data, "profileImage");
    if (
      profileImage !== undefined &&
      !profileImage.startsWith("http://") &&
      !profileImage.startsWith("https://")
    ) {
      throw new DomainHttpsError("invalid-argument", "رابط الصورة الشخصية غير صالح.");
    }

    // Hash the validated request payload for idempotency binding.
    const requestPayload = {
      name,
      email,
      phone,
      vehicleType: vehicleType || "",
      address: address || "",
      profileImage: profileImage || "",
    };
    const requestHash = createHash("sha256")
      .update(JSON.stringify(requestPayload))
      .digest("hex");

    // Scope the idempotency key to the authenticated admin and operation.
    const idempotencyDocId = `admin_create_captain:${adminUid}:${idempotencyKey}`;
    const idempotencyRef = this.db.collection("idempotency_keys").doc(idempotencyDocId);

    // Phase 1: Reserve the operation record and reserved UID atomically inside a
    // Firestore transaction. Two concurrent calls with the same admin UID, key,
    // and payload cannot reserve different UIDs because the transaction is
    // serialized on the idempotency document. Firebase Auth calls stay outside
    // the transaction.
    const reservation = await this.db.runTransaction(async (tx) => {
      const existingSnap = await tx.get(idempotencyRef);

      if (existingSnap.exists) {
        const previous = existingSnap.data() ?? {};
        const previousHash = readString(previous, "requestHash");
        const previousState = readString(previous, "state");
        const reservedUid = readString(previous, "reservedUid");
        const previousEmail = readString(previous, "expectedEmail");

        if (previousHash !== requestHash) {
          throw new DomainHttpsError(
            "invalid-argument",
            "مفتاح منع التكرار مستخدم لطلب يختلف عن الطلب الأصلي."
          );
        }

        if (previousState === "completed" && reservedUid) {
          return {
            action: "replay" as const,
            reservedUid,
            previousEmail,
            previousState,
          };
        }

        // Recoverable states: creating_auth, creating_profile, failed.
        // Do not overwrite an active reservation; reuse the existing reserved UID.
        return {
          action: "recover" as const,
          reservedUid,
          previousState,
          previousEmail,
        };
      }

      // New reservation: generate the UID and persist the operation record
      // atomically inside the transaction.
      const reservedUid = `capt_${createHash("sha256")
        .update(`${adminUid}:${email}:${this.effects.now()}:${randomInt(100000, 999999)}`)
        .digest("hex")
        .slice(0, 32)}`;

      await tx.set(idempotencyRef, {
        idempotencyKey,
        adminUid,
        operation: "adminCreateCaptain",
        requestHash,
        state: "creating_auth",
        reservedUid,
        expectedEmail: email,
        createdAt: this.effects.sentinels.serverTimestamp(),
        updatedAt: this.effects.sentinels.serverTimestamp(),
      });

      return {
        action: "create" as const,
        reservedUid,
        previousState: undefined,
        previousEmail: undefined,
      };
    });

    // Phase 2: Handle replay — operation already completed (outside transaction).
    if (reservation.action === "replay") {
      return {
        success: true,
        captainUid: reservation.reservedUid,
        captainId: reservation.reservedUid,
        provisioningStatus: "pending",
        isApproved: false,
        emailVerified: false,
        canReceiveOrders: false,
        isReplay: true,
        resetEmailRequired: true,
        email: reservation.previousEmail,
      };
    }

    const reservedUid = reservation.reservedUid;
    const previousEmail = reservation.previousEmail;

    // Phase 3: Auth creation/recovery — always outside the Firestore transaction.
    let userRecord: {uid: string; email: string | null; emailVerified: boolean} | undefined;

    if (reservedUid && previousEmail === email) {
      // Recover an existing Auth user at the reserved UID (in-progress/failed retries).
      // Only auth/user-not-found allows proceeding to createUser. Any other lookup
      // failure is recorded as uid_lookup_failed and surfaced as an internal error.
      // If getUser succeeds but the email differs, this is an intentional UID collision.
      let lookupResult: {uid: string; email: string | null; emailVerified: boolean} | undefined;
      let lookupError: unknown;
      try {
        lookupResult = await this.auth.getUser(reservedUid);
      } catch (err) {
        lookupError = err;
      }

      if (lookupError) {
        const authErrCode =
          lookupError && typeof lookupError === "object" && "code" in lookupError
            ? String((lookupError as {code?: unknown}).code)
            : undefined;
        if (authErrCode === "auth/user-not-found") {
          // Fall through to createUser — the UID is free.
          userRecord = undefined;
        } else {
          // Any other lookup failure: record uid_lookup_failed and return internal error.
          await idempotencyRef.set(
            {
              state: "failed",
              error: "uid_lookup_failed",
              updatedAt: this.effects.sentinels.serverTimestamp(),
            },
            {merge: true}
          );
          throw new DomainHttpsError(
            "internal",
            "تعذر التحقق من الحساب الحالي في المصادقة."
          );
        }
      } else if (lookupResult) {
        // getUser succeeded — check whether the email matches.
        if (lookupResult.email !== email) {
          // Same UID but different email: intentional UID collision.
          // This throw is outside any try/catch so it is never converted to
          // uid_lookup_failed / internal.
          await idempotencyRef.set(
            {
              state: "failed",
              error: "uid_collision",
              updatedAt: this.effects.sentinels.serverTimestamp(),
            },
            {merge: true}
          );
          throw new DomainHttpsError(
            "already-exists",
            "معرف المستخدم محجوز بالفعل لبريد إلكتروني مختلف."
          );
        }
        // Same UID + same email: recover the existing Auth user (retry path).
        userRecord = lookupResult;
      }
    }

    if (!userRecord) {
      // Step 1: Create the Firebase Auth account (outside the transaction).
      try {
        const created = await this.auth.createUser({
          uid: reservedUid!,
          email,
          displayName: name,
          emailVerified: false,
        });
        userRecord = {uid: created.uid, email, emailVerified: false};
      } catch (err) {
        const code =
          err !== null && typeof err === "object" && "code" in err
            ? String((err as {code?: unknown}).code ?? "")
            : "";

        if (code === "auth/email-already-exists") {
          await idempotencyRef.set(
            {
              state: "failed",
              error: "email_already_exists",
              updatedAt: this.effects.sentinels.serverTimestamp(),
            },
            {merge: true}
          );
          throw new DomainHttpsError(
            "already-exists",
            "هذا البريد الإلكتروني مستخدم بالفعل من حساب آخر. لا يمكن إنشاء حساب كابتن جديد بنفس البريد الإلكتروني."
          );
        }

        if (code === "auth/uid-already-exists") {
          // UID collision: check whether the existing account matches our expected email.
          // getUser is separated from the email comparison so that a lookup failure
          // is handled independently from an intentional already-exists rejection.
          let existingUser: {uid: string; email: string | null; emailVerified: boolean} | undefined;
          try {
            existingUser = await this.auth.getUser(reservedUid!);
          } catch {
            await idempotencyRef.set(
              {
                state: "failed",
                error: "uid_lookup_failed",
                updatedAt: this.effects.sentinels.serverTimestamp(),
              },
              {merge: true}
            );
            throw new DomainHttpsError(
              "internal",
              "تعذر التحقق من الحساب الحالي في المصادقة."
            );
          }

          if (existingUser.email === email) {
            // Same UID + same email: recover the existing Auth user (retry path).
            userRecord = existingUser;
          } else {
            // Same UID but different email: intentional UID collision.
            // Record uid_collision and reject with already-exists. This intentional
            // error is thrown outside any catch so it is never converted to
            // uid_lookup_failed / internal.
            await idempotencyRef.set(
              {
                state: "failed",
                error: "uid_collision",
                updatedAt: this.effects.sentinels.serverTimestamp(),
              },
              {merge: true}
            );
            throw new DomainHttpsError(
              "already-exists",
              "معرف المستخدم محجوز بالفعل لبريد إلكتروني مختلف."
            );
          }
        } else {
          await idempotencyRef.set(
            {
              state: "failed",
              error: code || "unknown",
              updatedAt: this.effects.sentinels.serverTimestamp(),
            },
            {merge: true}
          );
          throw new DomainHttpsError(
            "internal",
            "فشل إنشاء حساب المصادقة للكابتن."
          );
        }
      }
    }

    if (!userRecord) {
      throw new DomainHttpsError(
        "internal",
        "تعذر تحديد حساب الكابتن المُنشأ."
      );
    }

    const captainUid = userRecord.uid;

    // Phase 4: Create the Firestore captain profile (if not already present).
    await idempotencyRef.set(
      {state: "creating_profile", updatedAt: this.effects.sentinels.serverTimestamp()},
      {merge: true}
    );

    const captainRef = this.db.collection("captains").doc(captainUid);
    const captainSnap = await captainRef.get();
    if (!captainSnap.exists) {
      await captainRef.set({
        uid: captainUid,
        name,
        email,
        phone,
        vehicleType: vehicleType || "",
        address: address || "",
        profileImage: profileImage || "",
        photoURL: profileImage || "",
        profileImagePath: profileImage || "",
        accountType: "captain",
        role: "captain",
        accountStatus: "pending",
        isApproved: false,
        emailVerified: false,
        status: "pending",
        isOnline: false,
        isLoggedIn: false,
        canReceiveOrders: false,
        isReceivingOrders: false,
        receiveOrders: false,
        ordersCount: 0,
        totalOrdersCount: 0,
        rating: 5.0,
        createdBy: adminUid,
        createdVia: "adminCreateCaptain",
        createdAt: this.effects.sentinels.serverTimestamp(),
        updatedAt: this.effects.sentinels.serverTimestamp(),
        statusUpdatedAt: this.effects.sentinels.serverTimestamp(),
      });
    }

    // Phase 5: Mark the operation completed.
    await idempotencyRef.set(
      {
        state: "completed",
        completedAt: this.effects.sentinels.serverTimestamp(),
        updatedAt: this.effects.sentinels.serverTimestamp(),
      },
      {merge: true}
    );

    return {
      success: true,
      captainUid,
      captainId: captainUid,
      provisioningStatus: "pending",
      isApproved: false,
      emailVerified: false,
      canReceiveOrders: false,
      isReplay: false,
      resetEmailRequired: true,
      email,
    };
  }
}
