import {initializeApp} from "firebase-admin/app";
import {createHash, randomInt} from "node:crypto";
import {getFirestore, FieldValue, GeoPoint, Firestore, Transaction} from "firebase-admin/firestore";
import {getAuth} from "firebase-admin/auth";
import {getStorage} from "firebase-admin/storage";
import {getMessaging} from "firebase-admin/messaging";
import {setGlobalOptions} from "firebase-functions";
import {defineSecret} from "firebase-functions/params";
import * as logger from "firebase-functions/logger";
import {
  onDocumentCreated,
  onDocumentDeleted,
  onDocumentUpdated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {onTaskDispatched} from "firebase-functions/v2/tasks";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {
  createAdminCaptainApprovalEffects,
  createAdminDatabaseAdapter,
  createAdminManualSubscriptionEffects,
  createAdminServerEffects,
} from "./firebaseAdapter.js";
import {CaptainApprovalServerService} from "./captainApprovalService.js";
import {CaptainProvisioningServerService} from "./captainProvisioningService.js";
import {ManualSubscriptionsServerService} from "./manualSubscriptionsService.js";
import {OrderServerService} from "./ordersService.js";
import {getCairoTimeContext, getCaptainShiftKeyAtTime, isCaptainInActiveShift} from "./shifts.js";
import {
  createDailyOrdersDryRunSummary,
  getCairoDateBounds,
  getPreviousCairoDateKey,
  readOrdersForCairoDate,
} from "./dailyOrdersSync.js";
import {buildMerchantReport} from "./merchantReports.js";
import {generateBatalAiAnswer} from "./aiAssistant.js";
import {getBatalAiOperationalContext} from "./aiOperationalContext.js";
import {DomainHttpsError, ReassignTaskPayload} from "./types.js";
import {
  assertMerchantAndSubscriptionValid,
  evaluateVerifiedAdminAccess,
  MAX_LOCATION_AGE_MS,
  MAX_PACKAGE_CAPTAINS,
  MIN_PACKAGE_CAPTAINS,
  parseTimestampMs,
  extractCoordinates,
  extractOrderCaptainUid,
  readNormalizedOrderStatus,
  readNumber,
  readString,
  resolveCanonicalPlanIdentifier,
  resolveCaptainAccountStatus,
  resolveEffectiveCaptainLimit,
  isTerminalMerchantOrderStatus,
} from "./validators.js";

initializeApp();
setGlobalOptions({region: "us-central1", maxInstances: 10});

const cloudflareTurnstileSecret = defineSecret("CLOUDFLARE_TURNSTILE_SECRET");
const analyticsHmacSecret = defineSecret("ANALYTICS_HMAC_SECRET");

/** Server-side Cloudflare challenge verification before admin email/password sign-in. */
export const verifyAdminLoginTurnstile = onCall(
  {
    region: "us-central1",
    invoker: "public",
    secrets: [cloudflareTurnstileSecret],
  },
  async (request) => {
    const token = (request.data as {token?: unknown} | undefined)?.token;
    if (typeof token !== "string" || token.length < 10 || token.length > 2048) {
      throw new HttpsError("invalid-argument", "يرجى إكمال اختبار الحماية.");
    }

    const secret = cloudflareTurnstileSecret.value();
    if (!secret) {
      logger.error("Cloudflare Turnstile secret is not configured.");
      throw new HttpsError("unavailable", "خدمة التحقق الأمني غير مهيأة حالياً.");
    }

    try {
      const body = new URLSearchParams({secret, response: token});
      if (request.rawRequest.ip) body.set("remoteip", request.rawRequest.ip);
      const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        headers: {"content-type": "application/x-www-form-urlencoded"},
        body,
      });
      if (!response.ok) {
        throw new HttpsError("unavailable", "تعذر إتمام التحقق الأمني. حاول مرة أخرى.");
      }

      const result = await response.json() as {
        success?: boolean;
        action?: string;
        hostname?: string;
        "error-codes"?: string[];
      };
      if (result.success !== true || result.action !== "admin_login" ||
          result.hostname !== "elbatalexpress.web.app") {
        logger.warn("Cloudflare Turnstile rejected an admin login challenge.", {
          success: result.success === true,
          action: result.action,
          hostname: result.hostname,
          errorCodes: result["error-codes"] ?? [],
        });
        throw new HttpsError("permission-denied", "فشل التحقق الأمني. أعد المحاولة.");
      }
      return {success: true};
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      logger.error("Cloudflare Turnstile verification failed.", {
        error: error instanceof Error ? error.message : String(error),
      });
      throw new HttpsError("unavailable", "تعذر الاتصال بخدمة التحقق الأمني. حاول مرة أخرى.");
    }
  }
);


/**
 * Close the previous Cairo business day with a server-read wallet balance.
 * This creates a durable daily balance snapshot without allowing clients to
 * write or alter financial records.
 */
export const snapshotCaptainDailyWalletBalances = onSchedule(
  {
    schedule: "55 23 * * *",
    timeZone: "Africa/Cairo",
    region: "us-central1",
  },
  async () => {
    const db = getFirestore();
    const closedDayKey = getCairoTimeContext(Date.now()).dayKey;

    const captainsSnapshot = await db.collection("captains").get();
    const docs = captainsSnapshot.docs;
    let written = 0;

    for (let offset = 0; offset < docs.length; offset += 450) {
      const batch = db.batch();
      const chunk = docs.slice(offset, offset + 450);
      for (const captainDoc of chunk) {
        const rawBalance = captainDoc.get("walletBalance");
        if (rawBalance === undefined || rawBalance === null) continue;
        const balance = Number(rawBalance);
        if (!Number.isFinite(balance)) continue;

        const dailyWalletRef = captainDoc.ref
          .collection("daily_wallets")
          .doc(closedDayKey);
        batch.set(dailyWalletRef, {
          captainId: captainDoc.id,
          dayKey: closedDayKey,
          balanceAtClose: balance,
          closingBalance: balance,
          isClosed: true,
          snapshotAt: FieldValue.serverTimestamp(),
        }, {merge: true});
        written += 1;
      }
      await batch.commit();
    }

    logger.info("Captain daily wallet balances snapshotted", {
      dayKey: closedDayKey,
      captainCount: docs.length,
      snapshotsWritten: written,
    });
  }
);


/**
 * Archive the previous Cairo calendar month for every captain.
 *
 * Monthly wallet documents are the durable archive: their earning ledger entries
 * remain in captains/{captainId}/transactions and retain their original monthKey.
 * Closing is idempotent and deliberately does not reset legacy walletBalance.
 */
export const closePreviousMonthCaptainWallets = onSchedule(
  {
    schedule: "5 0 1 * *",
    timeZone: "Africa/Cairo",
    region: "us-central1",
    retryCount: 3,
  },
  async () => {
    const db = getFirestore();
    const currentMonthKey = getCairoTimeContext(Date.now()).monthKey;
    const [yearText, monthText] = currentMonthKey.split("-");
    const currentYear = Number(yearText);
    const currentMonth = Number(monthText);
    if (
      !Number.isInteger(currentYear) ||
      !Number.isInteger(currentMonth) ||
      currentMonth < 1 ||
      currentMonth > 12
    ) {
      throw new Error("Invalid Cairo month key; monthly wallet archive was not run.");
    }
    const previousMonthDate = new Date(Date.UTC(currentYear, currentMonth - 2, 1));
    const previousMonthKey = [
      previousMonthDate.getUTCFullYear(),
      String(previousMonthDate.getUTCMonth() + 1).padStart(2, "0"),
    ].join("-");

    const monthlyWallets = await db
      .collectionGroup("monthly_wallets")
      .where("monthKey", "==", previousMonthKey)
      .get();

    let closed = 0;
    let alreadyClosed = 0;
    for (let offset = 0; offset < monthlyWallets.docs.length; offset += 450) {
      const batch = db.batch();
      const chunk = monthlyWallets.docs.slice(offset, offset + 450);
      let writesInBatch = 0;
      for (const walletDoc of chunk) {
        const wallet = walletDoc.data();
        if (wallet.status === "closed") {
          alreadyClosed += 1;
          continue;
        }
        const totalEarnings = Number(wallet.totalEarnings ?? 0);
        const deliveredOrdersCount = Number(wallet.deliveredOrdersCount ?? 0);
        batch.set(walletDoc.ref, {
          status: "closed",
          closedAt: FieldValue.serverTimestamp(),
          archivedAt: FieldValue.serverTimestamp(),
          archiveVersion: 1,
          archivedTotalEarnings: Number.isFinite(totalEarnings) ? totalEarnings : 0,
          archivedDeliveredOrdersCount: Number.isFinite(deliveredOrdersCount)
            ? deliveredOrdersCount
            : 0,
          updatedAt: FieldValue.serverTimestamp(),
        }, {merge: true});
        writesInBatch += 1;
      }
      if (writesInBatch > 0) {
        await batch.commit();
        closed += writesInBatch;
      }
    }

    logger.info("Previous Cairo month captain wallets archived.", {
      monthKey: previousMonthKey,
      matchedWallets: monthlyWallets.size,
      closed,
      alreadyClosed,
    });
  }
);


const dbAdapter = createAdminDatabaseAdapter(getFirestore());
const service = new OrderServerService(
  dbAdapter,
  createAdminServerEffects()
);
const manualSubService = new ManualSubscriptionsServerService(
  dbAdapter,
  createAdminManualSubscriptionEffects()
);
const captainApprovalService = new CaptainApprovalServerService(
  dbAdapter,
  createAdminCaptainApprovalEffects()
);

function mapError(err: unknown): HttpsError {
  if (err instanceof HttpsError) return err;
  if (err instanceof DomainHttpsError) {
    return new HttpsError(err.code, err.message);
  }
  const originalCode =
    err && typeof err === "object" && "code" in err
      ? String((err as {code?: unknown}).code ?? "unknown").slice(0, 80)
      : "unknown";
  const diagnosticCode = "ORDER_SERVER_INTERNAL";
  logger.error("Unhandled Cloud Function order error", {
    diagnosticCode,
    originalCode,
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  return new HttpsError(
    "internal",
    "حدث خطأ غير متوقع في الخادم أثناء تنفيذ العملية.",
    {diagnosticCode, originalCode}
  );
}

function isCaptainReadyForDispatch(data: Record<string, unknown> | undefined): boolean {
  if (!data || data.isOnline !== true) return false;
  if (readString(data, "workStatus").toLowerCase() !== "working" || data.readyConfirmed !== true ||
      !readString(data, "readyShiftKey") ||
      readString(data, "readyShiftKey") !== readString(data, "workingShiftKey")) return false;
  if (resolveCaptainAccountStatus(data) !== "approved") return false;
  const status = readString(data, "status").toLowerCase();
  const presence = (readString(data, "presenceStatus") || "available").toLowerCase();
  const availability = (readString(data, "availabilityStatus") || "available").toLowerCase();
  const unavailable = new Set(["offline", "busy", "unavailable", "paused", "on_trip"]);
  return ["online", "active", "approved"].includes(status) &&
    data.canReceiveOrders !== false &&
    data.isReceivingOrders !== false &&
    data.receiveOrders !== false &&
    data.isBlocked !== true &&
    data.isSuspended !== true &&
    !unavailable.has(presence) &&
    !unavailable.has(availability) &&
    !readString(data, "currentOrderId") &&
    !readString(data, "activeOfferOrderId");
}

async function enforceCaptainEmailLookupRateLimit(ipAddress: string, phone: string): Promise<void> {
  const db = getFirestore();
  const nowMs = Date.now();
  const windowMs = 15 * 60 * 1000;
  const normalizedPhone = phone.replace(/[^0-9+]/g, "").slice(0, 32) || "missing";
  const scopes = [
    {name: "ip", value: ipAddress || "unknown", maxAttempts: 30},
    {name: "phone", value: normalizedPhone, maxAttempts: 6},
  ];

  for (const scope of scopes) {
    const digest = createHash("sha256").update(scope.value).digest("hex");
    const ref = db.collection("security_rate_limits")
      .doc(`captain-email-lookup-${scope.name}-${digest}`);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data() ?? {};
      const windowStartedAtMs = readNumber(data, "windowStartedAtMs") ?? 0;
      const attempts = readNumber(data, "attempts") ?? 0;
      const inWindow = nowMs - windowStartedAtMs < windowMs;
      if (inWindow && attempts >= scope.maxAttempts) {
        throw new HttpsError(
          "resource-exhausted",
          "تم تجاوز عدد محاولات البحث عن الحساب. حاول مرة أخرى بعد 15 دقيقة."
        );
      }
      tx.set(ref, {
        scope: scope.name,
        windowStartedAtMs: inWindow ? windowStartedAtMs : nowMs,
        attempts: inWindow ? attempts + 1 : 1,
        expiresAt: new Date(nowMs + 24 * 60 * 60 * 1000),
        updatedAt: FieldValue.serverTimestamp(),
      }, {merge: true});
    });
  }
}

/**
 * Callable 1: Authoritative order acceptance by authenticated captain.
 */
/**
 * Server-authoritative captain shift presence transition.
 * Clients cannot write workStatus/readyConfirmed directly; the server checks approval,
 * the canonical Cairo shift schedule, and the explicit Ready confirmation.
 */
export const updateCaptainShiftPresence = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const uid = request.auth?.uid;
      if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول أولاً.");
      const payload = (request.data ?? {}) as Record<string, unknown>;
      const action = readString(payload, "action").toLowerCase();
      if (!["ready", "working", "offline"].includes(action)) {
        throw new HttpsError("invalid-argument", "حالة الكابتن المطلوبة غير صحيحة.");
      }

      const captainRef = getFirestore().collection("captains").doc(uid);
      const captainSnap = await captainRef.get();
      if (!captainSnap.exists) throw new HttpsError("not-found", "ملف الكابتن غير موجود.");
      const captainData = (captainSnap.data() ?? {}) as Record<string, unknown>;
      if (captainData.accountType !== "captain" && captainData.role !== "captain") {
        throw new HttpsError("permission-denied", "هذا الحساب ليس حساب كابتن.");
      }

      if (action === "offline") {
        if (captainData.isOnline === false &&
            captainData.workStatus === "off_shift" &&
            captainData.readyConfirmed === false &&
            !captainData.readyShiftKey && !captainData.workingShiftKey) {
          return {success: true, workStatus: "off_shift", unchanged: true};
        }
        await captainRef.update({
          isOnline: false,
          workStatus: "off_shift",
          readyConfirmed: false,
          readyShiftKey: FieldValue.delete(),
          workingShiftKey: FieldValue.delete(),
          presenceStatus: "offline",
          availabilityStatus: "offline",
          updatedAt: FieldValue.serverTimestamp(),
        });
        return {success: true, workStatus: "off_shift"};
      }

      if (resolveCaptainAccountStatus(captainData) !== "approved") {
        throw new HttpsError("permission-denied", "حساب الكابتن غير معتمد أو موقوف.");
      }

      const nowMs = Date.now();
      if (action === "ready") {
        const shiftKey = await getCaptainShiftKeyAtTime(dbAdapter, uid, captainData, nowMs);
        if (!shiftKey) {
          throw new HttpsError(
            "failed-precondition",
            "يمكن تأكيد الجاهزية قبل الشفت بـ30 دقيقة فقط أو أثناء الشفت الحالي."
          );
        }
        if (captainData.isOnline === true &&
            (captainData.workStatus === "ready" || captainData.workStatus === "working") &&
            captainData.readyConfirmed === true &&
            captainData.readyShiftKey === shiftKey &&
            (captainData.workStatus !== "working" || captainData.workingShiftKey === shiftKey)) {
          return {success: true, workStatus: "ready", unchanged: true};
        }
        await captainRef.update({
          isOnline: true,
          workStatus: "ready",
          readyConfirmed: true,
          readyShiftKey: shiftKey,
          readyConfirmedAt: FieldValue.serverTimestamp(),
          presenceStatus: "ready",
          availabilityStatus: "ready",
          updatedAt: FieldValue.serverTimestamp(),
        });
        return {success: true, workStatus: "ready"};
      }

      const activeShift = await isCaptainInActiveShift(dbAdapter, uid, captainData, nowMs);
      if (!activeShift) {
        throw new HttpsError("failed-precondition", "لا يمكن بدء العمل خارج وقت الشفت.");
      }
      const currentShiftKey = await getCaptainShiftKeyAtTime(dbAdapter, uid, captainData, nowMs);
      if (!currentShiftKey) {
        throw new HttpsError("failed-precondition", "تعذر تحديد الشفت الحالي.");
      }
      if (captainData.isOnline === true &&
          captainData.workStatus === "working" &&
          captainData.readyConfirmed === true &&
          captainData.readyShiftKey === currentShiftKey &&
          captainData.workingShiftKey === currentShiftKey) {
        return {success: true, workStatus: "working", unchanged: true};
      }
      // The authenticated captain's explicit "متصل" action is the readiness
      // confirmation when a shift is already active. Promote ready + working
      // in one server write so a separate "ready" callable cannot leave the
      // UI briefly online and then fail during the second transition.
      await captainRef.update({
        isOnline: true,
        workStatus: "working",
        readyConfirmed: true,
        readyShiftKey: currentShiftKey,
        workingShiftKey: currentShiftKey,
        readyConfirmedAt: FieldValue.serverTimestamp(),
        presenceStatus: "working",
        availabilityStatus: "working",
        updatedAt: FieldValue.serverTimestamp(),
      });
      return {success: true, workStatus: "working"};
    } catch (err) {
      throw mapError(err);
    }
  }
);

export const acceptOrder = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await service.acceptOrder(request.auth?.uid, payload);
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Callable 2: Captain records arrival at merchant pickup location.
 */
export const captainArrivedAtMerchant = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await service.captainArrivedAtMerchant(request.auth?.uid, payload);
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Callable 3: Captain confirms picking up order from merchant.
 */
export const confirmPickup = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await service.confirmPickup(request.auth?.uid, payload);
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Callable 4: Captain submits customer details and verified receipt Storage path.
 */
export const submitCustomerDeliveryDetails = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await service.submitCustomerDeliveryDetails(
        request.auth?.uid,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Callable 5: Atomic idempotent delivery completion and wallet credit.
 */

/**
 * Returns a short-lived image URL only after verifying that the authenticated merchant
 * owns the order (receipt) or an order assigned to the captain (profile photo).
 * This is a narrow fallback for private Storage objects; it does not relax Storage rules.
 */
export const getMerchantOrderImageUrl = onCall(
  {region: "us-central1"},
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول أولاً.");

    const storagePath = readString(
      (request.data ?? {}) as Record<string, unknown>,
      "storagePath"
    ).trim().replace(/^\/+/, "");
    if (!storagePath || storagePath.length > 1024 ||
        storagePath.includes("..") || storagePath.includes("\\") ||
        storagePath.includes("?") || storagePath.includes("#")) {
      throw new HttpsError("invalid-argument", "مسار الصورة غير صالح.");
    }

    const db = getFirestore();
    const merchantSnap = await db.collection("merchants").doc(uid).get();
    if (!merchantSnap.exists) {
      throw new HttpsError("permission-denied", "هذا الحساب ليس حساب تاجر معتمداً.");
    }

    let authorized = false;
    if (storagePath.startsWith("orders/")) {
      const match = storagePath.match(/^orders\/([^/]+)\/receipts\/[^/]+$/);
      if (!match) throw new HttpsError("invalid-argument", "مسار إيصال الطلب غير صالح.");
      const orderSnap = await db.collection("orders").doc(match[1]).get();
      if (!orderSnap.exists) throw new HttpsError("not-found", "الطلب غير موجود.");
      const order = (orderSnap.data() ?? {}) as Record<string, unknown>;
      const ownsOrder = ["merchantId", "userId", "restaurantId", "storeId", "vendorId", "ownerId"]
        .some((key) => order[key] === uid);
      const recordedReceipt = [
        "receiptImagePath", "receiptImageUrl", "receiptPath", "receiptUrl",
        "receipt_image_path", "receipt_image_url",
      ].some((key) => order[key] === storagePath);
      authorized = ownsOrder && recordedReceipt;
    } else if (storagePath.startsWith("captains/")) {
      const match = storagePath.match(/^captains\/([^/]+)\/profile\/profile\.jpg$/);
      if (!match) throw new HttpsError("invalid-argument", "مسار صورة الكابتن غير صالح.");
      const captainId = match[1];
      const orderId = readString(
        (request.data ?? {}) as Record<string, unknown>,
        "orderId"
      ).trim();
      if (!orderId || orderId.length > 128 || orderId.includes("/")) {
        throw new HttpsError("invalid-argument", "معرف الطلب مطلوب للتحقق من صلاحية صورة الكابتن.");
      }

      const [captainSnap, orderSnap] = await Promise.all([
        db.collection("captains").doc(captainId).get(),
        db.collection("orders").doc(orderId).get(),
      ]);
      if (!captainSnap.exists) throw new HttpsError("not-found", "ملف الكابتن غير موجود.");
      if (!orderSnap.exists) throw new HttpsError("not-found", "الطلب غير موجود.");

      // Authorize against this exact order only; never infer access from another order
      // that happens to belong to the same merchant/captain pair.
      const order = (orderSnap.data() ?? {}) as Record<string, unknown>;
      const assignedCaptain = [
        "captainId", "captainUid", "driverId", "assignedCaptainId",
      ].some((key) => order[key] === captainId);
      const ownsOrder = [
        "merchantId", "userId", "restaurantId", "storeId", "vendorId", "ownerId",
      ].some((key) => order[key] === uid);
      authorized = assignedCaptain && ownsOrder;
    } else {
      throw new HttpsError("invalid-argument", "نوع الصورة غير مدعوم.");
    }

    if (!authorized) {
      throw new HttpsError("permission-denied", "غير مسموح لهذا التاجر بعرض هذه الصورة.");
    }

    const file = getStorage().bucket().file(storagePath);
    const [exists] = await file.exists();
    if (!exists) throw new HttpsError("not-found", "ملف الصورة غير موجود في التخزين.");

    const expiresAt = Date.now() + 15 * 60 * 1000;
    const [url] = await file.getSignedUrl({action: "read", expires: expiresAt});
    return {url, expiresAt};
  }
);

export const confirmDelivery = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await service.confirmDelivery(request.auth?.uid, payload);
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Callable 6: Server-verified offer expiry or explicit decline.
 */
export const expireDeliveryOffer = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await service.expireDeliveryOffer(request.auth?.uid, payload);
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Callable 7: Read-only captain email lookup by phone number during pre-login.
 */
export const resolveCaptainEmailByPhone = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      const phone = readString(payload, "phone", "phoneNumber", "mobile");
      await enforceCaptainEmailLookupRateLimit(request.rawRequest.ip || "unknown", phone);
      return await service.resolveCaptainEmailByPhone(payload);
    } catch (err) {
      throw mapError(err);
    }
  }
);


async function requireAdminUid(
  uid: string | undefined,
  claims: Record<string, unknown>
): Promise<string> {
  const cleanUid = typeof uid === "string" ? uid.trim() : "";
  let adminDoc: {exists: boolean; data: () => Record<string, unknown> | undefined} | null = null;

  // A verified, allowlisted admin email can be authorized without depending on
  // an optional profile-document read. If that read fails, the validator below
  // still enforces the verified-email allowlist; it never grants access by default.
  if (cleanUid) {
    try {
      adminDoc = await getFirestore().collection("admins").doc(cleanUid).get();
    } catch (err) {
      logger.warn("Admin profile lookup failed; evaluating verified email allowlist", {
        uid: cleanUid,
        code: err && typeof err === "object" && "code" in err
          ? String((err as {code?: unknown}).code ?? "unknown")
          : "unknown",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  try {
    const verified = evaluateVerifiedAdminAccess({
      authContext: cleanUid ? {uid: cleanUid, token: claims} : undefined,
      adminDocExists: Boolean(adminDoc?.exists),
      adminDocData: adminDoc?.exists ? (adminDoc.data() ?? {}) : undefined,
    });
    return verified.uid;
  } catch (err) {
    throw mapError(err);
  }
}

/**
 * Admin-only, read-only preview of daily order analytics.
 * Reads bounded Firestore pages and returns totals only.
 * It does not contact Supabase, write data, or schedule future work.
 */
export const previewDailyOrdersAnalytics = onCall(
  {
    region: "us-central1",
    timeoutSeconds: 120,
    memory: "512MiB",
    maxInstances: 1,
    serviceAccount: "cf-analytics-sync@el-batal-express-956ae.iam.gserviceaccount.com",
    secrets: [analyticsHmacSecret],
  },
  async (request) => {
    await requireAdminUid(
      request.auth?.uid,
      (request.auth?.token ?? {}) as Record<string, unknown>
    );

    const payload = (request.data ?? {}) as Record<string, unknown>;
    if (
      payload.date !== undefined &&
      (typeof payload.date !== "string" || !payload.date.trim())
    ) {
      throw new HttpsError("invalid-argument", "التاريخ يجب أن يكون بصيغة YYYY-MM-DD.");
    }

    const dateKey = typeof payload.date === "string"
      ? payload.date.trim()
      : getPreviousCairoDateKey();

    try {
      getCairoDateBounds(dateKey);
    } catch {
      throw new HttpsError("invalid-argument", "تاريخ المعاينة غير صالح.");
    }

    try {
      const hmacSecret = analyticsHmacSecret.value();
      if (hmacSecret.length < 32) {
        throw new HttpsError(
          "failed-precondition",
          "سر تحليلات التجار غير مهيأ بشكل صحيح."
        );
      }

      const readResult = await readOrdersForCairoDate(getFirestore(), dateKey);
      const summary = createDailyOrdersDryRunSummary(
        dateKey,
        readResult,
        hmacSecret
      );

      logger.info("Daily orders analytics dry-run completed", {
        dateKey,
        firestoreDocumentsRead: summary.firestoreDocumentsRead,
        uniqueOrdersRead: summary.uniqueOrdersRead,
        merchantDayRows: summary.merchantDayRows,
        ordersIncluded: summary.ordersIncluded,
        ordersSkipped: summary.ordersSkipped,
        supabaseWrites: 0,
      });

      return summary;
    } catch (error) {
      if (error instanceof HttpsError) throw error;

      const errorCode =
        error && typeof error === "object" && "code" in error
          ? String((error as {code?: unknown}).code ?? "unknown").slice(0, 80)
          : "unknown";
      logger.error("Daily orders analytics dry-run failed", {
        dateKey,
        errorName: error instanceof Error ? error.name : typeof error,
        errorCode,
        errorMessage: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });

      throw new HttpsError(
        "internal",
        "تعذر تنفيذ معاينة تحليلات الطلبات حالياً."
      );
    }
  }
);


/**
 * Admin-only, read-only merchant activity report for one Cairo calendar day.
 * Source documents are bounded; no PII beyond merchant display name is returned.
 */
export const previewMerchantReport = onCall(
  {region: "us-central1", timeoutSeconds: 120, memory: "512MiB", maxInstances: 1},
  async (request) => {
    await requireAdminUid(
      request.auth?.uid,
      (request.auth?.token ?? {}) as Record<string, unknown>
    );

    const payload = (request.data ?? {}) as Record<string, unknown>;
    if (
      payload.date !== undefined &&
      (typeof payload.date !== "string" || !payload.date.trim())
    ) {
      throw new HttpsError("invalid-argument", "التاريخ يجب أن يكون بصيغة YYYY-MM-DD.");
    }
    const dateKey = typeof payload.date === "string"
      ? payload.date.trim()
      : getPreviousCairoDateKey();
    try {
      getCairoDateBounds(dateKey);
    } catch {
      throw new HttpsError("invalid-argument", "تاريخ التقرير غير صالح.");
    }

    try {
      const db = getFirestore();
      const [merchantsSnapshot, restaurantsSnapshot, orderRead] = await Promise.all([
        db.collection("merchants").limit(5001).get(),
        db.collection("restaurants").limit(5001).get(),
        readOrdersForCairoDate(db, dateKey),
      ]);
      if (merchantsSnapshot.size > 5000 || restaurantsSnapshot.size > 5000) {
        throw new HttpsError(
          "resource-exhausted",
          "عدد سجلات التجار تجاوز حد التقرير الآمن. يلزم تقسيم القراءة إلى صفحات."
        );
      }
      const documents = new Map<string, {id: string; data: Record<string, unknown>}>();
      for (const snapshot of [restaurantsSnapshot, merchantsSnapshot]) {
        for (const document of snapshot.docs) {
          documents.set(document.id, {id: document.id, data: document.data()});
        }
      }
      const result = buildMerchantReport(dateKey, Array.from(documents.values()), orderRead);
      logger.info("Merchant read-only report completed", {
        dateKey,
        merchantsTotal: result.merchantsTotal,
        ordersTotal: result.ordersTotal,
        ordersMatchedToMerchant: result.ordersMatchedToMerchant,
      });
      return result;
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      logger.error("Merchant report read failed", {
        dateKey,
        error: error instanceof Error ? error.message : "unknown",
      });
      throw new HttpsError("internal", "تعذر تحميل تقرير التجار حالياً.");
    }
  }
);

const alibabaQwenApiKey = defineSecret("ALIBABA_QWEN_API_KEY");

/**
 * Admin-only callable endpoint for the Batal Express AI assistant.
 * It loads only bounded, aggregate, read-only operational context from approved collections.
 */
export const askBatalAI = onCall(
  {
    region: "us-central1",
    timeoutSeconds: 45,
    memory: "256MiB",
    maxInstances: 3,
    secrets: [alibabaQwenApiKey],
  },
  async (request) => {
    await requireAdminUid(
      request.auth?.uid,
      (request.auth?.token ?? {}) as Record<string, unknown>
    );
    const payload = (request.data ?? {}) as Record<string, unknown>;
    const message = typeof payload.message === "string" ? payload.message : "";

    let operationalContext = "";
    try {
      operationalContext = await getBatalAiOperationalContext(getFirestore(), message);
    } catch (err) {
      logger.error("Batal AI read-only operational context lookup failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      throw new HttpsError(
        "unavailable",
        "تعذر قراءة ملخص بيانات التشغيل حالياً. حاول مرة أخرى."
      );
    }

    return generateBatalAiAnswer(
      {message, context: operationalContext},
      alibabaQwenApiKey.value()
    );
  }
);

/**
 * Admin-only push notification sender for approved captains.
 * FCM tokens remain server-side; the client can only request a validated audience.
 */
export const sendCaptainPushNotification = onCall(
  {region: "us-central1", timeoutSeconds: 120},
  async (request) => {
    try {
      await requireAdminUid(
        request.auth?.uid,
        (request.auth?.token ?? {}) as Record<string, unknown>
      );

      const payload = (request.data ?? {}) as Record<string, unknown>;
      const audience = readString(payload, "audience").trim().toLowerCase();
      const title = readString(payload, "title").trim();
      const body = readString(payload, "body").trim();
      const captainId = readString(payload, "captainId").trim();
      const imageUrl = readString(payload, "imageUrl").trim();

      if (imageUrl) {
        if (imageUrl.length > 2048) {
          throw new HttpsError("invalid-argument", "رابط صورة الإشعار غير صالح.");
        }
        try {
          const parsedImageUrl = new URL(imageUrl);
          const bucketName = getStorage().bucket().name;
          const decodedPath = decodeURIComponent(parsedImageUrl.pathname);
          if (
            parsedImageUrl.hostname !== "firebasestorage.googleapis.com" ||
            !decodedPath.startsWith(`/v0/b/${bucketName}/o/captain_notifications/`) ||
            !parsedImageUrl.searchParams.has("token")
          ) {
            throw new Error("Untrusted notification image URL");
          }
        } catch {
          throw new HttpsError("invalid-argument", "يجب اختيار صورة مرفوعة إلى مساحة صور إشعارات البطل إكسبريس.");
        }
      }

      if (!["all", "online", "single"].includes(audience)) {
        throw new HttpsError("invalid-argument", "نوع المستلمين غير صحيح.");
      }
      if (title.length < 2 || title.length > 80) {
        throw new HttpsError("invalid-argument", "عنوان الإشعار يجب أن يكون بين حرفين و80 حرفاً.");
      }
      if (body.length < 2 || body.length > 500) {
        throw new HttpsError("invalid-argument", "نص الإشعار يجب أن يكون بين حرفين و500 حرف.");
      }
      if (audience === "single" && (!captainId || captainId.includes("/") || captainId.length > 128)) {
        throw new HttpsError("invalid-argument", "يرجى اختيار كابتن صحيح.");
      }

      const db = getFirestore();
      const captainCollection = db.collection("captains");
      const captainDocs = audience === "single"
        ? [await captainCollection.doc(captainId).get()]
        : (await captainCollection.get()).docs;

      const eligible = captainDocs.filter((doc) => {
        if (!doc.exists) return false;
        const data = (doc.data() ?? {}) as Record<string, unknown>;
        if (resolveCaptainAccountStatus(data) !== "approved") return false;
        if (audience === "online" && data.isOnline !== true) return false;
        return true;
      });

      const recipients = eligible
        .map((doc) => {
          const data = (doc.data() ?? {}) as Record<string, unknown>;
          return {
            captainId: doc.id,
            token: readString(data, "fcmToken", "pushToken").trim(),
          };
        })
        .filter((recipient) => recipient.token.length > 0);

      const skippedNoTokenCount = eligible.length - recipients.length;
      if (eligible.length === 0) {
        throw new HttpsError(
          "failed-precondition",
          "لا يوجد كباتن معتمدون ضمن الاختيار الحالي."
        );
      }

      // One stable ID is shared by the audit log, every captain inbox item,
      // and the FCM data payload. Inbox delivery does not depend on an FCM token.
      const notificationRef = db.collection("captain_notification_logs").doc();
      let inboxRecipientCount = 0;
      for (let offset = 0; offset < eligible.length; offset += 450) {
        const batch = db.batch();
        const chunk = eligible.slice(offset, offset + 450);
        for (const captainDoc of chunk) {
          batch.create(captainDoc.ref.collection("inbox").doc(notificationRef.id), {
            notificationId: notificationRef.id,
            title,
            body,
            imageUrl: imageUrl || null,
            hasImage: Boolean(imageUrl),
            audience,
            sentBy: request.auth?.uid ?? null,
            sentAt: FieldValue.serverTimestamp(),
            isRead: false,
            readAt: null,
          });
          inboxRecipientCount += 1;
        }
        await batch.commit();
      }
      let successCount = 0;
      let failureCount = 0;
      const recipientIds = new Set(recipients.map((recipient) => recipient.captainId));
      const deliveryResults: Array<{
        captainId: string;
        captainName: string;
        status: "sent" | "failed" | "skipped_no_token";
        errorCode: string | null;
      }> = eligible
        .filter((captainDoc) => !recipientIds.has(captainDoc.id))
        .map((captainDoc) => {
          const data = (captainDoc.data() ?? {}) as Record<string, unknown>;
          return {
            captainId: captainDoc.id,
            captainName: readString(data, "fullName", "name", "displayName") || "كابتن بدون اسم",
            status: "skipped_no_token",
            errorCode: "missing_fcm_token",
          };
        });
      const messaging = getMessaging();

      // FCM accepts at most 500 messages per sendEach call. Keep per-captain
      // outcomes (never tokens) so administrators can inspect delivery history.
      for (let offset = 0; offset < recipients.length; offset += 500) {
        const chunk = recipients.slice(offset, offset + 500);
        const messages = chunk.map((recipient) => ({
          token: recipient.token,
          notification: {title, body, ...(imageUrl ? {imageUrl} : {})},
          data: {
            type: "admin_notification",
            notificationId: notificationRef.id,
            title,
            body,
            ...(imageUrl ? {imageUrl} : {}),
            sentAt: String(Date.now()),
          },
          android: {
            priority: "high" as const,
            notification: {sound: "default", ...(imageUrl ? {imageUrl} : {})},
          },
        }));
        const batchResponse = await messaging.sendEach(messages);
        successCount += batchResponse.successCount;
        failureCount += batchResponse.failureCount;
        batchResponse.responses.forEach((sendResponse, index) => {
          const recipient = chunk[index];
          const captainData = eligible.find((doc) => doc.id === recipient.captainId)?.data() ?? {};
          deliveryResults.push({
            captainId: recipient.captainId,
            captainName: readString(captainData as Record<string, unknown>, "fullName", "name", "displayName") || "كابتن بدون اسم",
            status: sendResponse.success ? "sent" : "failed",
            errorCode: sendResponse.success ? null : (sendResponse.error?.code ?? "unknown"),
          });
        });
      }

      await notificationRef.set({
        title,
        body,
        imageUrl: imageUrl || null,
        hasImage: Boolean(imageUrl),
        audience,
        captainId: audience === "single" ? captainId : null,
        eligibleCaptainCount: eligible.length,
        recipientCount: recipients.length,
        inboxRecipientCount,
        skippedNoTokenCount,
        successCount,
        failureCount,
        sentBy: request.auth?.uid ?? null,
        createdAt: FieldValue.serverTimestamp(),
        status: failureCount === 0 && skippedNoTokenCount === 0 ? "sent" : successCount > 0 ? "partially_sent" : "inbox_saved_push_failed",
      });

      // Keep delivery details in a subcollection to avoid the Firestore 1 MiB
      // document limit when an announcement targets many captains.
      for (let offset = 0; offset < deliveryResults.length; offset += 450) {
        const batch = db.batch();
        const chunk = deliveryResults.slice(offset, offset + 450);
        for (const delivery of chunk) {
          batch.set(notificationRef.collection("recipients").doc(delivery.captainId), {
            ...delivery,
            recordedAt: FieldValue.serverTimestamp(),
          });
        }
        await batch.commit();
      }

      logger.info("Captain push notification processed", {
        notificationId: notificationRef.id,
        audience,
        recipientCount: recipients.length,
        successCount,
        failureCount,
        skippedNoTokenCount,
      });

      return {
        success: inboxRecipientCount > 0,
        notificationId: notificationRef.id,
        recipientCount: recipients.length,
        inboxRecipientCount,
        successCount,
        failureCount,
        skippedNoTokenCount,
      };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      logger.error("Captain push notification failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      throw new HttpsError("internal", "تعذر إرسال الإشعارات حالياً. يرجى المحاولة مرة أخرى.");
    }
  }
);


export const sendMerchantPushNotification = onCall(
  {region: "us-central1", timeoutSeconds: 120},
  async (request) => {
    try {
      await requireAdminUid(
        request.auth?.uid,
        (request.auth?.token ?? {}) as Record<string, unknown>
      );

      const payload = (request.data ?? {}) as Record<string, unknown>;
      const audience = readString(payload, "audience").trim().toLowerCase();
      const title = readString(payload, "title").trim();
      const body = readString(payload, "body").trim();
      const merchantId = readString(payload, "merchantId").trim();
      const imageUrl = readString(payload, "imageUrl").trim();

      if (imageUrl) {
        if (imageUrl.length > 2048) {
          throw new HttpsError("invalid-argument", "رابط صورة الإشعار غير صالح.");
        }
        try {
          const parsedImageUrl = new URL(imageUrl);
          const bucketName = getStorage().bucket().name;
          const decodedPath = decodeURIComponent(parsedImageUrl.pathname);
          if (
            parsedImageUrl.hostname !== "firebasestorage.googleapis.com" ||
            !decodedPath.startsWith(`/v0/b/${bucketName}/o/merchant_notifications/`) ||
            !parsedImageUrl.searchParams.has("token")
          ) {
            throw new Error("Untrusted notification image URL");
          }
        } catch {
          throw new HttpsError("invalid-argument", "يجب اختيار صورة مرفوعة إلى مساحة صور إشعارات البطل إكسبريس.");
        }
      }

      if (!["all", "single"].includes(audience)) {
        throw new HttpsError("invalid-argument", "نوع المستلمين غير صحيح.");
      }
      if (title.length < 2 || title.length > 80) {
        throw new HttpsError("invalid-argument", "عنوان الإشعار يجب أن يكون بين حرفين و80 حرفاً.");
      }
      if (body.length < 2 || body.length > 500) {
        throw new HttpsError("invalid-argument", "نص الإشعار يجب أن يكون بين حرفين و500 حرف.");
      }
      if (audience === "single" && (!merchantId || merchantId.includes("/") || merchantId.length > 128)) {
        throw new HttpsError("invalid-argument", "يرجى اختيار تاجر صحيح.");
      }

      const db = getFirestore();
      const merchantCollection = db.collection("merchants");
      const merchantDocs = audience === "single"
        ? [await merchantCollection.doc(merchantId).get()]
        : (await merchantCollection.get()).docs;

      const eligible = merchantDocs.filter((doc) => {
        if (!doc.exists) return false;
        const data = (doc.data() ?? {}) as Record<string, unknown>;
        if (readString(data, "accountType").trim().toLowerCase() !== "merchant") return false;
        const status = readString(data, "status", "accountStatus").trim().toLowerCase();
        if (["suspended", "disabled", "blocked", "rejected", "inactive"].includes(status)) return false;
        return true;
      });

      const recipients = eligible
        .map((doc) => {
          const data = (doc.data() ?? {}) as Record<string, unknown>;
          return {
            merchantId: doc.id,
            token: readString(data, "fcmToken", "pushToken").trim(),
          };
        })
        .filter((recipient) => recipient.token.length > 0);

      const skippedNoTokenCount = eligible.length - recipients.length;
      if (eligible.length === 0) {
        throw new HttpsError(
          "failed-precondition",
          "لا يوجد تجار صالحون ضمن الاختيار الحالي."
        );
      }

      // One stable ID is shared by the audit log, every merchant inbox item,
      // and the FCM data payload. Inbox delivery does not depend on an FCM token.
      const notificationRef = db.collection("merchant_notification_logs").doc();
      let inboxRecipientCount = 0;
      for (let offset = 0; offset < eligible.length; offset += 450) {
        const batch = db.batch();
        const chunk = eligible.slice(offset, offset + 450);
        for (const merchantDoc of chunk) {
          batch.create(merchantDoc.ref.collection("notifications").doc(notificationRef.id), {
            notificationId: notificationRef.id,
            title,
            body,
            imageUrl: imageUrl || null,
            hasImage: Boolean(imageUrl),
            audience,
            sentBy: request.auth?.uid ?? null,
            sentAt: FieldValue.serverTimestamp(),
            isRead: false,
            readAt: null,
          });
          inboxRecipientCount += 1;
        }
        await batch.commit();
      }
      let successCount = 0;
      let failureCount = 0;
      const recipientIds = new Set(recipients.map((recipient) => recipient.merchantId));
      const deliveryResults: Array<{
        merchantId: string;
        merchantName: string;
        status: "sent" | "failed" | "skipped_no_token";
        errorCode: string | null;
      }> = eligible
        .filter((merchantDoc) => !recipientIds.has(merchantDoc.id))
        .map((merchantDoc) => {
          const data = (merchantDoc.data() ?? {}) as Record<string, unknown>;
          return {
            merchantId: merchantDoc.id,
            merchantName: readString(data, "restaurantName", "businessName", "merchantName", "name", "fullName", "displayName") || "تاجر بدون اسم",
            status: "skipped_no_token",
            errorCode: "missing_fcm_token",
          };
        });
      const messaging = getMessaging();

      // FCM accepts at most 500 messages per sendEach call. Keep per-merchant
      // outcomes (never tokens) so administrators can inspect delivery history.
      for (let offset = 0; offset < recipients.length; offset += 500) {
        const chunk = recipients.slice(offset, offset + 500);
        const messages = chunk.map((recipient) => ({
          token: recipient.token,
          notification: {title, body, ...(imageUrl ? {imageUrl} : {})},
          data: {
            type: "admin_notification",
            notificationId: notificationRef.id,
            title,
            body,
            ...(imageUrl ? {imageUrl} : {}),
            sentAt: String(Date.now()),
          },
          android: {
            priority: "high" as const,
            notification: {sound: "default", clickAction: "OPEN_MERCHANT_INBOX", ...(imageUrl ? {imageUrl} : {})},
          },
        }));
        const batchResponse = await messaging.sendEach(messages);
        successCount += batchResponse.successCount;
        failureCount += batchResponse.failureCount;
        batchResponse.responses.forEach((sendResponse, index) => {
          const recipient = chunk[index];
          const merchantData = eligible.find((doc) => doc.id === recipient.merchantId)?.data() ?? {};
          deliveryResults.push({
            merchantId: recipient.merchantId,
            merchantName: readString(merchantData as Record<string, unknown>, "restaurantName", "businessName", "merchantName", "name", "fullName", "displayName") || "تاجر بدون اسم",
            status: sendResponse.success ? "sent" : "failed",
            errorCode: sendResponse.success ? null : (sendResponse.error?.code ?? "unknown"),
          });
        });
      }

      await notificationRef.set({
        title,
        body,
        imageUrl: imageUrl || null,
        hasImage: Boolean(imageUrl),
        audience,
        merchantId: audience === "single" ? merchantId : null,
        eligibleMerchantCount: eligible.length,
        recipientCount: recipients.length,
        inboxRecipientCount,
        skippedNoTokenCount,
        successCount,
        failureCount,
        sentBy: request.auth?.uid ?? null,
        createdAt: FieldValue.serverTimestamp(),
        status: failureCount === 0 && skippedNoTokenCount === 0 ? "sent" : successCount > 0 ? "partially_sent" : "inbox_saved_push_failed",
      });

      // Keep delivery details in a subcollection to avoid the Firestore 1 MiB
      // document limit when an announcement targets many merchants.
      for (let offset = 0; offset < deliveryResults.length; offset += 450) {
        const batch = db.batch();
        const chunk = deliveryResults.slice(offset, offset + 450);
        for (const delivery of chunk) {
          batch.set(notificationRef.collection("recipients").doc(delivery.merchantId), {
            ...delivery,
            recordedAt: FieldValue.serverTimestamp(),
          });
        }
        await batch.commit();
      }

      logger.info("Merchant push notification processed", {
        notificationId: notificationRef.id,
        audience,
        recipientCount: recipients.length,
        successCount,
        failureCount,
        skippedNoTokenCount,
      });

      return {
        success: inboxRecipientCount > 0,
        notificationId: notificationRef.id,
        recipientCount: recipients.length,
        inboxRecipientCount,
        successCount,
        failureCount,
        skippedNoTokenCount,
      };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      logger.error("Merchant push notification failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      throw new HttpsError("internal", "تعذر إرسال الإشعارات حالياً. يرجى المحاولة مرة أخرى.");
    }
  }
);


function requireOrderId(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new HttpsError("invalid-argument", "معرف الطلب مطلوب.");
  }
  const value = raw.trim().replace(/^#+/, "").trim();
  if (!value || value.length > 128 || value.includes("/")) {
    throw new HttpsError("invalid-argument", "معرف الطلب غير صالح.");
  }
  return value;
}

function generateDistinctOrderCode(): string {
  const firstDigit = randomInt(1, 10);
  const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((digit) => digit !== firstDigit);
  const digits = [firstDigit];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  digits.push(...pool.slice(0, 5));
  return digits.join("");
}

function isClosedMerchantOrderStatus(status: string): boolean {
  return isTerminalMerchantOrderStatus(status);
}

const PERMANENT_DISPATCH_ERROR_CODES = new Set<DomainHttpsError["code"]>([
  "invalid-argument",
  "permission-denied",
  "not-found",
  "failed-precondition",
]);

/**
 * Persist non-retryable order-data failures for admin review. Transient infrastructure
 * failures are deliberately rethrown so the Firestore event retry policy can recover.
 */
async function recordPermanentDispatchFailure(
  orderId: string,
  error: DomainHttpsError
): Promise<void> {
  const db = getFirestore();
  const orderRef = db.collection("orders").doc(orderId);
  const alertRef = db.collection("notifications").doc(`dispatch_failed_${orderId}`);

  await db.runTransaction(async (tx) => {
    const [orderSnap, alertSnap] = await Promise.all([
      tx.get(orderRef),
      tx.get(alertRef),
    ]);
    if (!orderSnap.exists) return;

    const order = orderSnap.data() ?? {};
    if (
      extractOrderCaptainUid(order) ||
      isClosedMerchantOrderStatus(readNormalizedOrderStatus(order))
    ) return;

    const now = FieldValue.serverTimestamp();
    tx.update(orderRef, {
      dispatchStatus: "dispatch_failed",
      dispatchFailureCode: error.code,
      dispatchFailureMessage: error.message.slice(0, 400),
      dispatchFailedAt: now,
      updatedAt: now,
    });

    if (!alertSnap.exists) {
      tx.set(alertRef, {
        type: "order_dispatch_failed",
        targetRole: "admin",
        title: "تعذر بدء توزيع طلب",
        message: `تعذر توزيع الطلب ${readString(order, "orderNumber") || orderId}: ${error.message}`,
        orderId,
        orderNumber: readString(order, "orderNumber", "order_number") || orderId,
        reason: error.message,
        isRead: false,
        createdAt: now,
      });
    }
  });
}

/**
 * Executes dispatch for a Firestore event. Known invalid business data is recorded
 * once for admin action; unexpected errors are rethrown to activate event retries.
 */
async function dispatchOrderFromEvent(
  orderId: string,
  triggerName: string
): Promise<void> {
  try {
    await service.dispatchNewOrSearchingOrder(orderId);
  } catch (err) {
    logger.error(`Order dispatch trigger failed: ${triggerName}`, {
      orderId,
      error: err instanceof Error ? err.message : String(err),
    });

    if (
      err instanceof DomainHttpsError &&
      PERMANENT_DISPATCH_ERROR_CODES.has(err.code)
    ) {
      await recordPermanentDispatchFailure(orderId, err);
      return;
    }

    throw err;
  }
}

/**
 * Converts Firestore Timestamp, Date, ISO date, or epoch values to milliseconds.
 */
function timestampToMillis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1_000_000_000_000 ? Math.round(numeric * 1000) : Math.round(numeric);
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object") {
    const timestamp = value as {toMillis?: () => number; seconds?: number; _seconds?: number; nanoseconds?: number};
    if (typeof timestamp.toMillis === "function") {
      const parsed = timestamp.toMillis();
      return Number.isFinite(parsed) ? parsed : null;
    }
    const seconds = Number(timestamp.seconds ?? timestamp._seconds);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.round(seconds * 1000 + Number(timestamp.nanoseconds || 0) / 1_000_000);
    }
  }
  return null;
}

async function buildMerchantSubscriptionResponse(merchantId: string, requestedCaptains = 1) {
  const db = getFirestore();
  const merchantRef = db.collection("merchants").doc(merchantId);
  const subscriptionRef = db.collection("subscriptions").doc(merchantId);
  const capacityRef = merchantRef.collection("capacity").doc("current");
  const [merchantSnap, subscriptionSnap, capacitySnap] = await Promise.all([
    merchantRef.get(),
    subscriptionRef.get(),
    capacityRef.get(),
  ]);
  const merchant = merchantSnap.data() ?? {};
  const subscription = subscriptionSnap.data() ?? {};
  const capacity = capacitySnap.data() ?? {};
  let activeCaptainsCount = 0;

  if (capacity.capacityInitialized === true) {
    // Match the same serialized reservation source used by merchantCreateOrder.
    // This avoids scanning the merchant's entire order history on every subscription refresh.
    const reservedOrderIds = Array.isArray(capacity.reservedOrderIds)
      ? capacity.reservedOrderIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    activeCaptainsCount = new Set(reservedOrderIds).size;
  } else {
    // One-time compatibility fallback for merchants whose capacity ledger has not
    // yet been initialized by the order-creation transaction.
    const [byMerchant, byRestaurant, byUser] = await Promise.all([
      db.collection("orders").where("merchantId", "==", merchantId).get(),
      db.collection("orders").where("restaurantId", "==", merchantId).get(),
      db.collection("orders").where("userId", "==", merchantId).get(),
    ]);
    const activeOrderIds = new Set<string>();
    for (const snapshot of [byMerchant, byRestaurant, byUser]) {
      for (const orderDoc of snapshot.docs) {
        if (!isClosedMerchantOrderStatus(readNormalizedOrderStatus(orderDoc.data() ?? {}))) {
          activeOrderIds.add(orderDoc.id);
        }
      }
    }
    activeCaptainsCount = activeOrderIds.size;
  }
  const {planId, planKey} = resolveCanonicalPlanIdentifier(merchant, subscription);
  const planName =
    readString(subscription, "planName", "packageName", "plan") ||
    readString(merchant, "planName", "packageName", "plan");
  const captainLimit = resolveEffectiveCaptainLimit(merchant, subscription);
  const price = readNumber(subscription, "price", "amount") ?? readNumber(merchant, "price") ?? 0;
  const statusRaw = readString(subscription, "status", "subscriptionStatus") ||
    readString(merchant, "subscriptionStatus");
  let status = statusRaw.trim().toLowerCase();
  const merchantStatus = readString(merchant, "status").toLowerCase();
  const merchantApproved = merchantSnap.exists &&
    readString(merchant, "accountType").toLowerCase() === "merchant" &&
    (["approved", "active"].includes(merchantStatus) || merchant.isApproved === true);
  const activeFlags = subscription.isActive === true ||
    subscription.isSubscribed === true || merchant.isSubscribed === true;
  const subscriptionStatusActive = [
    "active", "approved", "trial", "enabled", "valid", "subscribed", "نشط", "نشطة", "ساري", "سارية",
  ].includes(status) || (!status && activeFlags);
  const endDateMs = timestampToMillis(
    subscription.expiresAt ?? subscription.endDate ?? subscription.expiryDate ??
    subscription.subscriptionEndDate ?? merchant.subscriptionEndDate ?? merchant.subscriptionExpiresAt
  );
  const startDateMs = timestampToMillis(
    subscription.activatedAt ?? subscription.startDate ?? subscription.subscriptionStartDate ??
    merchant.subscriptionStartDate
  );
  const nowMs = Date.now();
  const expiryEffectiveMs = endDateMs !== null && new Date(endDateMs).getUTCHours() === 0 &&
    new Date(endDateMs).getUTCMinutes() === 0 && new Date(endDateMs).getUTCSeconds() === 0
    ? endDateMs + 86_400_000 - 1 : endDateMs;
  let validationError = "";
  if (!merchantSnap.exists || readString(merchant, "accountType").toLowerCase() !== "merchant") {
    validationError = "تعذر العثور على بيانات حساب التاجر.";
    status = "not_found";
  } else if (!merchantApproved) {
    validationError = "حساب التاجر في انتظار موافقة الإدارة.";
    status = "merchant_pending";
  } else if (!subscriptionSnap.exists) {
    validationError = "لم يتم العثور على اشتراك التاجر.";
    status = "unsubscribed";
  } else if (!subscriptionStatusActive) {
    validationError = "لا يوجد اشتراك نشط لهذا التاجر.";
    status = status || "inactive";
  } else if (captainLimit <= 0) {
    validationError = "الباقة الحالية لا تسمح بطلب الكباتن.";
  } else if (expiryEffectiveMs !== null && nowMs > expiryEffectiveMs) {
    validationError = "انتهت فترة اشتراكك، يرجى تجديد الاشتراك.";
    status = "expired";
  } else {
    try {
      assertMerchantAndSubscriptionValid(merchantId, merchant, subscription, nowMs);
    } catch (err) {
      validationError = err instanceof Error ? err.message : "الاشتراك غير صالح حالياً.";
      if (!status) status = "inactive";
    }
  }
  const isActive = validationError === "";
  const remainingCaptains = Math.max(0, captainLimit - activeCaptainsCount);
  const requested = Math.max(
    MIN_PACKAGE_CAPTAINS,
    Math.min(MAX_PACKAGE_CAPTAINS, Math.floor(Number(requestedCaptains) || 1))
  );
  const capacityAllowed = activeCaptainsCount + requested <= captainLimit;
  const remainingMillis = expiryEffectiveMs !== null ? Math.max(0, expiryEffectiveMs - nowMs) : 0;
  const errorMessage = validationError || (capacityAllowed ? undefined :
    activeCaptainsCount >= captainLimit
      ? `وصلت إلى الحد الأقصى لعدد الكباتن المتزامنين في باقتك (${captainLimit}).`
      : `المتبقي لك ${remainingCaptains} كابتن فقط من أصل ${captainLimit} في باقتك الحالية.`);
  return {
    merchantId,
    isValid: isActive && capacityAllowed,
    allowed: isActive && capacityAllowed,
    isActive,
    isSubscribed: isActive,
    status: status || (isActive ? "active" : "unsubscribed"),
    subscriptionStatus: status || (isActive ? "active" : "unsubscribed"),
    planId,
    planKey: planKey || undefined,
    packageId: planKey || undefined,
    planName,
    maxCaptains: captainLimit,
    captainLimit,
    price,
    startDate: startDateMs,
    activatedAt: startDateMs,
    endDate: endDateMs,
    expiresAt: endDateMs,
    remainingMillis,
    remainingDays: Math.floor(remainingMillis / 86_400_000),
    remainingHours: Math.floor(remainingMillis / 3_600_000),
    activeCaptainsCount,
    remainingCaptains,
    subscriptionVersion: readNumber(subscription, "subscriptionVersion") ??
      readNumber(merchant, "subscriptionVersion") ?? 1,
    updatedBy: readString(subscription, "updatedBy", "updatedByAdminUid") ||
      readString(merchant, "updatedBy") || undefined,
    paymentStatus: readString(subscription, "paymentStatus") ||
      readString(merchant, "paymentStatus") || (isActive ? "paid" : "unpaid"),
    paymentMethod: readString(subscription, "paymentMethod") ||
      readString(merchant, "paymentMethod") || undefined,
    errorMessage,
    reason: errorMessage,
    serverTimeMs: nowMs,
  };
}

export const getMerchantSubscription = onCall({region: "us-central1"}, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول أولاً.");
  if (request.auth?.token.email_verified !== true) {
    throw new HttpsError("failed-precondition", "يجب تأكيد البريد الإلكتروني أولاً.");
  }
  const merchantId = readString((request.data ?? {}) as Record<string, unknown>, "merchantId");
  if (merchantId && merchantId !== uid) {
    throw new HttpsError("permission-denied", "غير مسموح بالوصول لاشتراك تاجر آخر.");
  }
  return buildMerchantSubscriptionResponse(uid);
});

export const validateMerchantSubscription = onCall({region: "us-central1"}, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول أولاً.");
  if (request.auth?.token.email_verified !== true) {
    throw new HttpsError("failed-precondition", "يجب تأكيد البريد الإلكتروني أولاً.");
  }
  const payload = (request.data ?? {}) as Record<string, unknown>;
  return buildMerchantSubscriptionResponse(uid, payload.requestedCaptains as number);
});

/**
 * Merchant creates an order with a globally unique 6-digit code.
 * The code, idempotency key, capacity check, and order document are committed atomically.
 * Dispatch is performed only by the server-side order-created trigger.
 */
export const merchantCreateOrder = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const uid = request.auth?.uid;
      if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول أولاً.");
      if (request.auth?.token.email_verified !== true) {
        throw new HttpsError("permission-denied", "يجب تأكيد البريد الإلكتروني قبل إنشاء الطلب.");
      }

      const data = (request.data ?? {}) as Record<string, unknown>;
      const idempotencyKey = readString(data, "idempotencyKey");
      if (
        idempotencyKey.length < 16 ||
        idempotencyKey.length > 128 ||
        !/^[A-Za-z0-9_-]+$/.test(idempotencyKey)
      ) {
        throw new HttpsError("invalid-argument", "مفتاح منع تكرار الطلب غير صالح.");
      }

      const destinationAddress = readString(data, "destinationAddress", "deliveryAddress", "address");
      if (!destinationAddress || destinationAddress.length > 1000) {
        throw new HttpsError("invalid-argument", "عنوان التوصيل مطلوب ويجب ألا يتجاوز 1000 حرف.");
      }

      const customerName = readString(data, "customerName").slice(0, 200);
      const customerPhone = readString(data, "customerPhone").slice(0, 40);
      const orderDetails = readString(data, "orderDetails", "items").slice(0, 4000);
      const deliveryNotes = readString(data, "deliveryNotes", "notes").slice(0, 1000);
      // The merchant app is the only client allowed to enter the delivery fee.
      // Preserve the merchant-entered text for display and store a numeric EGP value
      // for dispatch, reporting, and server-side settlement. Never invent a fee.
      const serviceFee = readString(data, "serviceFee", "price");
      if (!serviceFee) {
        throw new HttpsError("invalid-argument", "يرجى إدخال قيمة خدمة التوصيل من تطبيق التاجر.");
      }
      const feeMatch = serviceFee.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
      if (!feeMatch) {
        throw new HttpsError("invalid-argument", "قيمة خدمة التوصيل يجب أن تحتوي على مبلغ رقمي واضح.");
      }
      const deliveryFee = Number(feeMatch[0]);
      if (!Number.isFinite(deliveryFee) || deliveryFee < 0 || deliveryFee > 100000) {
        throw new HttpsError("invalid-argument", "قيمة خدمة التوصيل غير صالحة.");
      }

      const customerLatitude = readNumber(data, "customerLatitude");
      const customerLongitude = readNumber(data, "customerLongitude");
      if (
        (customerLatitude === null) !== (customerLongitude === null) ||
        (customerLatitude !== null &&
          (customerLatitude < -90 || customerLatitude > 90 ||
           customerLongitude! < -180 || customerLongitude! > 180 ||
           (customerLatitude === 0 && customerLongitude === 0)))
      ) {
        throw new HttpsError("invalid-argument", "إحداثيات عنوان العميل غير صالحة.");
      }

      const db = getFirestore();
      const merchantRef = db.collection("merchants").doc(uid);
      const subscriptionRef = db.collection("subscriptions").doc(uid);
      const idempotencyRef = db.collection("idempotency_keys").doc(idempotencyKey);
      const ordersRef = db.collection("orders");
      const capacityRef = merchantRef.collection("capacity").doc("current");
      const merchantOrdersQueries = [
        ordersRef.where("merchantId", "==", uid),
        ordersRef.where("restaurantId", "==", uid),
        ordersRef.where("userId", "==", uid),
      ];

      // Idempotency is checked inside the transaction below. Avoid a separate
      // document read/round trip before starting the atomic reservation.

      const MAX_CODE_ATTEMPTS = 25;
      for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt++) {
        const orderCode = generateDistinctOrderCode();
        const orderRef = ordersRef.doc();
        const codeRef = db.collection("order_codes").doc(orderCode);
        const nowMs = Date.now();

        try {
          const result = await db.runTransaction(async (tx) => {
            const [
              merchantSnap,
              subscriptionSnap,
              codeSnap,
              keySnap,
              capacitySnap,
            ] = await Promise.all([
              tx.get(merchantRef),
              tx.get(subscriptionRef),
              tx.get(codeRef),
              tx.get(idempotencyRef),
              tx.get(capacityRef),
            ]);

            if (keySnap.exists) {
              const keyData = keySnap.data() ?? {};
              if (readString(keyData, "merchantId") !== uid) {
                throw new HttpsError("permission-denied", "مفتاح الطلب مستخدم لحساب آخر.");
              }
              return {
                replay: true,
                orderId: readString(keyData, "orderId"),
                orderCode: readString(keyData, "orderCode"),
                maxCaptains: 0,
                activeCaptainsCount: 0,
                remainingCaptains: 0,
                planId: 0,
                planName: "",
                subscriptionVersion: 1,
              };
            }

            if (!merchantSnap.exists || !subscriptionSnap.exists) {
              throw new HttpsError(
                "failed-precondition",
                "ملف التاجر أو سجل الاشتراك غير موجود؛ لا يمكن إنشاء الطلب."
              );
            }
            const merchant = merchantSnap.data() ?? {};
            const subscription = subscriptionSnap.data() ?? {};
            if (
              readString(merchant, "accountType").toLowerCase() !== "merchant" ||
              !["approved", "active"].includes(readString(merchant, "status").toLowerCase())
            ) {
              throw new HttpsError("permission-denied", "حساب التاجر غير معتمد أو غير نشط.");
            }
            assertMerchantAndSubscriptionValid(uid, merchant, subscription, nowMs);

            const maxCaptains = resolveEffectiveCaptainLimit(merchant, subscription);
            if (maxCaptains < MIN_PACKAGE_CAPTAINS || maxCaptains > MAX_PACKAGE_CAPTAINS) {
              throw new HttpsError("failed-precondition", "لا توجد باقة نشطة تسمح بطلب الكباتن.");
            }

            // The capacity document is the serialized source of truth after its first
            // initialization. Older merchants are reconciled once from legacy owner fields;
            // subsequent order requests avoid three collection queries on every transaction.
            const capacityData = capacitySnap.data() ?? {};
            const capacityVersion = readNumber(capacityData, "capacityVersion") ?? 0;
            const activeOrderIds = new Set<string>();
            if (capacityData.capacityInitialized === true) {
              const reservedIds = Array.isArray(capacityData.reservedOrderIds)
                ? capacityData.reservedOrderIds
                : [];
              for (const reservedId of reservedIds) {
                if (typeof reservedId === "string" && reservedId.trim()) {
                  activeOrderIds.add(reservedId.trim());
                }
              }
            } else {
              const [ordersByMerchantSnap, ordersByRestaurantSnap, ordersByUserSnap] =
                await Promise.all([
                  tx.get(merchantOrdersQueries[0]),
                  tx.get(merchantOrdersQueries[1]),
                  tx.get(merchantOrdersQueries[2]),
                ]);
              for (const snapshot of [
                ordersByMerchantSnap,
                ordersByRestaurantSnap,
                ordersByUserSnap,
              ]) {
                for (const orderDoc of snapshot.docs) {
                  if (!isClosedMerchantOrderStatus(
                    readNormalizedOrderStatus(orderDoc.data() ?? {})
                  )) activeOrderIds.add(orderDoc.id);
                }
              }
            }
            const activeOrderCount = activeOrderIds.size;
            if (activeOrderCount >= maxCaptains) {
              throw new HttpsError(
                "resource-exhausted",
                `وصلت إلى الحد المتزامن للباقة: ${activeOrderCount} من ${maxCaptains} طلبات نشطة.`
              );
            }

            if (codeSnap.exists) {
              throw new Error("ORDER_CODE_COLLISION");
            }

            const pickup = extractCoordinates(merchant);
            if (!pickup) {
              throw new HttpsError(
                "failed-precondition",
                "يرجى تحديد موقع المتجر وتحديث إحداثياته قبل طلب كابتن."
              );
            }

            const merchantName = readString(merchant, "name", "merchantName").trim();
            const merchantPhone = readString(merchant, "phone", "phoneNumber", "mobile").trim();
            const merchantImageCandidates = [
              readString(merchant, "logo"),
              readString(merchant, "photoUrl"),
              readString(merchant, "logoUrl"),
              readString(merchant, "imageUrl"),
              readString(merchant, "profileImageUrl"),
            ];
            const storeImage = merchantImageCandidates.find((value) => /^https?:\/\//i.test(value)) || "";
            const imagePathCandidates = [
              readString(merchant, "storagePath"),
              readString(merchant, "profileImagePath"),
              readString(merchant, "logoStoragePath"),
              ...merchantImageCandidates,
            ];
            const storeImagePath = imagePathCandidates.find((value) =>
              value.startsWith("gs://") || value.startsWith(`merchants/${uid}/`)
            ) || "";
            if (!merchantName) {
              throw new HttpsError("failed-precondition", "اسم التاجر غير مسجل في ملف المتجر.");
            }
            if (!merchantPhone) {
              throw new HttpsError("failed-precondition", "يرجى تسجيل رقم الهاتف الحقيقي في ملف التاجر قبل طلب كابتن.");
            }
            if (!storeImage && !storeImagePath) {
              throw new HttpsError("failed-precondition", "يرجى رفع صورة المتجر إلى ملف التاجر قبل طلب كابتن.");
            }
            const pickupAddress = readString(merchant, "address", "pickupAddress");
            const merchantPoint = new GeoPoint(pickup.lat, pickup.lng);
            const orderNumber = `#ELB-${orderCode}`;
            const orderPayload: Record<string, unknown> = {
              orderId: orderRef.id,
              orderNumber,
              orderCode,
              code: orderCode,
              order_code: orderCode,
              address: destinationAddress,
              destinationAddress,
              deliveryAddress: destinationAddress,
              price: serviceFee,
              totalAmount: serviceFee,
              serviceFee,
              deliveryFee,
              delivery_fee: deliveryFee,
              captainEarning: deliveryFee,
              customerName,
              customerPhone,
              orderDetails,
              items: orderDetails,
              itemsSummary: orderDetails || "طلب توصيل جديد",
              itemsCount: 1,
              orderTotalAmount: deliveryFee,
              deliveryNotes,
              notes: deliveryNotes,
              status: "pending",
              dispatchStatus: "searching",
              merchantId: uid,
              restaurantId: uid,
              userId: uid,
              merchantName,
              restaurantName: merchantName,
              storeName: merchantName,
              merchantPhone,
              storePhone: merchantPhone,
              merchantLogo: storeImage,
              merchantImageUrl: storeImage,
              storeImage,
              storeImagePath,
              merchantStoragePath: storeImagePath,
              merchantLocation: merchantPoint,
              pickupLocation: merchantPoint,
              pickupLat: pickup.lat,
              pickupLng: pickup.lng,
              restaurantLatitude: pickup.lat,
              restaurantLongitude: pickup.lng,
              pickupAddress,
              storeAddress: pickupAddress,
              captainId: null,
              driverId: null,
              offeredCaptainId: null,
              offeredCaptainName: null,
              offerGeneration: 0,
              offerExpiresAt: null,
              excludedCaptainIds: [],
              timedOutCaptainIds: [],
              customerDetailsSubmitted: false,
              customerDetailsConfirmed: false,
              customerDetailsRejected: false,
              merchantConfirmed: false,
              dispatchedBy: "merchant",
              dispatchAuthority: "dashboard_functions",
              createdByServerFunction: "merchantCreateOrder",
              createdAt: FieldValue.serverTimestamp(),
              created_at: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            };
            if (customerLatitude !== null && customerLongitude !== null) {
              const customerPoint = new GeoPoint(customerLatitude, customerLongitude);
              orderPayload.customerLocation = customerPoint;
              orderPayload.customerLatitude = customerLatitude;
              orderPayload.customerLongitude = customerLongitude;
            }

            tx.create(codeRef, {
              code: orderCode,
              orderCode,
              orderId: orderRef.id,
              merchantId: uid,
              createdAt: FieldValue.serverTimestamp(),
            });
            tx.create(idempotencyRef, {
              idempotencyKey,
              orderId: orderRef.id,
              orderCode,
              merchantId: uid,
              createdAt: FieldValue.serverTimestamp(),
            });
            tx.create(orderRef, orderPayload);
            const nextReservedOrderIds = [...activeOrderIds, orderRef.id];
            tx.set(capacityRef, {
              merchantId: uid,
              reservedOrderIds: nextReservedOrderIds,
              activeReservationsCount: nextReservedOrderIds.length,
              capacityInitialized: true,
              captainLimitSnapshot: maxCaptains,
              capacityVersion: capacityVersion + 1,
              lastReservedOrderId: orderRef.id,
              updatedAt: FieldValue.serverTimestamp(),
            }, {merge: true});

            const resolvedPlan = resolveCanonicalPlanIdentifier(merchant, subscription);
            return {
              replay: false,
              orderId: orderRef.id,
              orderCode,
              maxCaptains,
              activeCaptainsCount: activeOrderCount + 1,
              remainingCaptains: Math.max(0, maxCaptains - activeOrderCount - 1),
              planId: resolvedPlan.planId,
              planKey: resolvedPlan.planKey,
              planName: readString(subscription, "planName", "packageName", "name") ||
                readString(merchant, "planName", "packageName"),
              subscriptionVersion: readNumber(subscription, "subscriptionVersion") ?? 1,
            };
          });

          return {
            success: true,
            orderId: result.orderId,
            orderCode: result.orderCode,
            orderNumber: `#ELB-${result.orderCode}`,
            status: "pending",
            dispatchStatus: result.replay ? "existing" : "searching",
            captainLimit: result.maxCaptains,
            activeCaptainsCount: result.activeCaptainsCount,
            remainingCaptains: result.remainingCaptains,
            planId: result.planId,
            planKey: result.planKey || undefined,
            planName: result.planName,
            subscriptionVersion: result.subscriptionVersion,
            isReplay: result.replay,
          };
        } catch (err) {
          if (err instanceof Error && err.message === "ORDER_CODE_COLLISION") {
            continue;
          }
          throw err;
        }
      }

      throw new HttpsError(
        "resource-exhausted",
        "تعذر تخصيص كود طلب فريد بعد عدة محاولات. يرجى إعادة المحاولة."
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/** Backward-compatible merchant Android callable names. */
export const requestCaptains = merchantCreateOrder;
export const createOrderWithCode = merchantCreateOrder;

/**
 * Merchant cancels an order before it is picked up. Any matching offer/trip reservation
 * is released in the same transaction so the captain becomes eligible again.
 */
export const merchantCancelOrder = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const uid = request.auth?.uid;
      if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول أولاً.");
      if (request.auth?.token.email_verified !== true) {
        throw new HttpsError("permission-denied", "يجب تأكيد البريد الإلكتروني أولاً.");
      }

      const orderId = requireOrderId((request.data ?? {}).orderId);
      const reason = readString(request.data as Record<string, unknown>, "reason").slice(0, 500);
      const db = getFirestore();
      const orderRef = db.collection("orders").doc(orderId);
      const merchantRef = db.collection("merchants").doc(uid);
      const [merchantSnap] = await Promise.all([merchantRef.get()]);
      const merchant = merchantSnap.data() ?? {};
      if (
        !merchantSnap.exists ||
        readString(merchant, "accountType").toLowerCase() !== "merchant" ||
        !["approved", "active"].includes(readString(merchant, "status").toLowerCase())
      ) {
        throw new HttpsError("permission-denied", "حساب التاجر غير مؤهل لإلغاء الطلب.");
      }

      const result = await db.runTransaction(async (tx) => {
        const orderSnap = await tx.get(orderRef);
        if (!orderSnap.exists) throw new HttpsError("not-found", "الطلب غير موجود.");
        const order = orderSnap.data() ?? {};
        if (readString(order, "merchantId", "restaurantId", "userId") !== uid) {
          throw new HttpsError("permission-denied", "هذا الطلب لا يخص متجرك.");
        }
        const status = readNormalizedOrderStatus(order);
        if (["picked_up", "order_data_entered", "awaiting_merchant_confirmation",
          "awaiting_confirmation", "merchant_rejected", "en_route", "confirmed",
          "merchant_confirmed", "out_for_delivery", "delivering", "delivered",
          "completed", "done"].includes(status)) {
          throw new HttpsError(
            "failed-precondition",
            "لا يمكن إلغاء الطلب بعد استلامه من المتجر أو بدء توصيله."
          );
        }
        if (["cancelled", "canceled"].includes(status)) {
          return {alreadyCancelled: true};
        }

        const offeredUid = readString(order, "offeredCaptainId");
        const assignedUid = extractOrderCaptainUid(order);
        const captainIds = Array.from(new Set([offeredUid, assignedUid].filter(Boolean)));
        const captainRefs = captainIds.map((captainId) => db.collection("captains").doc(captainId));
        const captainSnaps = await Promise.all(captainRefs.map((ref) => tx.get(ref)));

        captainSnaps.forEach((snap, index) => {
          if (!snap.exists) return;
          const captain = snap.data() ?? {};
          const patch: Record<string, unknown> = {};
          if (readString(captain, "currentOrderId") === orderId) {
            patch.currentOrderId = null;
            patch.activeMerchantId = FieldValue.delete();
            patch.currentMerchantId = FieldValue.delete();
            if (readString(captain, "presenceStatus") === "on_trip") {
              patch.presenceStatus = "available";
            }
            if (readString(captain, "availabilityStatus") === "on_trip") {
              patch.availabilityStatus = "available";
            }
          }
          if (readString(captain, "activeOfferOrderId") === orderId) {
            patch.activeOfferOrderId = null;
            patch.activeOfferGeneration = null;
            patch.activeOfferExpiresAt = null;
          }
          if (Object.keys(patch).length > 0) {
            patch.updatedAt = FieldValue.serverTimestamp();
            tx.update(captainRefs[index], patch);
          }
        });

        tx.update(orderRef, {
          status: "cancelled",
          dispatchStatus: "cancelled",
          offeredCaptainId: null,
          offeredCaptainName: null,
          offerExpiresAt: null,
          cancelledAt: FieldValue.serverTimestamp(),
          cancelledBy: uid,
          cancellationReason: reason || "إلغاء من قبل التاجر",
          status_ar: "ملغي",
          updatedAt: FieldValue.serverTimestamp(),
        });
        return {alreadyCancelled: false};
      });

      return {success: true, orderId, ...result};
    } catch (err) {
      throw mapError(err);
    }
  }
);


/**
 * Merchant edits delivery details and the merchant-entered fee only while the order
 * is still searching and has not been offered or assigned to a captain.
 */
export const merchantUpdateOrderDetails = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const uid = request.auth?.uid;
      if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول أولاً.");
      if (request.auth?.token.email_verified !== true) {
        throw new HttpsError("permission-denied", "يجب تأكيد البريد الإلكتروني أولاً.");
      }

      const data = (request.data ?? {}) as Record<string, unknown>;
      const orderId = requireOrderId(data.orderId);
      const destinationAddress = readString(data, "destinationAddress", "deliveryAddress", "address");
      const orderDetails = readString(data, "orderDetails", "items").slice(0, 4000);
      const customerName = readString(data, "customerName").slice(0, 200);
      const customerPhone = readString(data, "customerPhone").slice(0, 40);
      const deliveryNotes = readString(data, "deliveryNotes", "notes").slice(0, 1000);
      const serviceFee = readString(data, "serviceFee", "price");
      if (!destinationAddress || destinationAddress.length > 1000) {
        throw new HttpsError("invalid-argument", "عنوان التوصيل مطلوب ويجب ألا يتجاوز 1000 حرف.");
      }
      if (!serviceFee) {
        throw new HttpsError("invalid-argument", "يرجى إدخال قيمة خدمة التوصيل من تطبيق التاجر.");
      }
      const feeMatch = serviceFee.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
      if (!feeMatch) {
        throw new HttpsError("invalid-argument", "قيمة خدمة التوصيل يجب أن تحتوي على مبلغ رقمي واضح.");
      }
      const deliveryFee = Number(feeMatch[0]);
      if (!Number.isFinite(deliveryFee) || deliveryFee < 0 || deliveryFee > 100000) {
        throw new HttpsError("invalid-argument", "قيمة خدمة التوصيل غير صالحة.");
      }

      const db = getFirestore();
      const merchantSnap = await db.collection("merchants").doc(uid).get();
      const merchant = merchantSnap.data() ?? {};
      if (
        !merchantSnap.exists ||
        readString(merchant, "accountType").toLowerCase() !== "merchant" ||
        !["approved", "active"].includes(readString(merchant, "status").toLowerCase())
      ) {
        throw new HttpsError("permission-denied", "حساب التاجر غير مؤهل لتعديل الطلب.");
      }

      const orderRef = db.collection("orders").doc(orderId);
      await db.runTransaction(async (tx) => {
        const orderSnap = await tx.get(orderRef);
        if (!orderSnap.exists) throw new HttpsError("not-found", "الطلب غير موجود.");
        const order = orderSnap.data() ?? {};
        if (readString(order, "merchantId", "restaurantId", "userId") !== uid) {
          throw new HttpsError("permission-denied", "هذا الطلب لا يخص متجرك.");
        }

        const status = readNormalizedOrderStatus(order);
        const assignedCaptainId = extractOrderCaptainUid(order);
        const offeredCaptainId = readString(order, "offeredCaptainId");
        if (
          assignedCaptainId ||
          offeredCaptainId ||
          !["pending", "searching"].includes(status)
        ) {
          throw new HttpsError(
            "failed-precondition",
            "لا يمكن تعديل الرسوم أو بيانات الطلب بعد إرسال العرض إلى كابتن أو بدء التنفيذ."
          );
        }

        tx.update(orderRef, {
          address: destinationAddress,
          destinationAddress,
          deliveryAddress: destinationAddress,
          orderDetails,
          items: orderDetails,
          customerName,
          customerPhone,
          deliveryNotes,
          notes: deliveryNotes,
          price: serviceFee,
          serviceFee,
          totalAmount: serviceFee,
          deliveryFee,
          delivery_fee: deliveryFee,
          captainEarning: deliveryFee,
          updatedAt: FieldValue.serverTimestamp(),
          merchantEditedAt: FieldValue.serverTimestamp(),
          merchantEditedBy: uid,
        });
      });

      return {success: true, orderId, serviceFee, deliveryFee};
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Admin creates an unassigned order. The created document is the source of truth;
 * the Firestore create trigger dispatches it to an eligible captain.
 */
export const adminCreateOrder = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const adminUid = await requireAdminUid(
        request.auth?.uid,
        (request.auth?.token ?? {}) as Record<string, unknown>
      );
      const data = (request.data ?? {}) as Record<string, unknown>;
      const merchantId = String(
        data.merchantId ?? data.restaurantId ?? ""
      ).trim();
      if (!merchantId || merchantId.length > 128 || merchantId.includes("/")) {
        throw new HttpsError("invalid-argument", "يجب تحديد التاجر الصحيح.");
      }

      const deliveryAddress = readString(data, "deliveryAddress", "customerAddress");
      if (!deliveryAddress) {
        throw new HttpsError("invalid-argument", "عنوان العميل مطلوب.");
      }

      const db = getFirestore();
      const [merchantSnap, restaurantSnap, subscriptionSnap] = await Promise.all([
        db.collection("merchants").doc(merchantId).get(),
        db.collection("restaurants").doc(merchantId).get(),
        db.collection("subscriptions").doc(merchantId).get(),
      ]);
      const merchantData = merchantSnap.exists
        ? merchantSnap.data()
        : restaurantSnap.exists
          ? restaurantSnap.data()
          : undefined;
      if (!merchantData || !subscriptionSnap.exists) {
        throw new HttpsError(
          "failed-precondition",
          "ملف التاجر أو سجل الاشتراك غير موجود."
        );
      }
      const merchantStatus = readString(merchantData, "status").toLowerCase();
      if (!["approved", "active"].includes(merchantStatus)) {
        throw new HttpsError("failed-precondition", "حساب التاجر غير معتمد أو غير نشط.");
      }
      assertMerchantAndSubscriptionValid(
        merchantId,
        merchantData,
        subscriptionSnap.data(),
        Date.now()
      );

      const pickup = extractCoordinates(merchantData);
      if (!pickup) {
        throw new HttpsError(
          "failed-precondition",
          "موقع التاجر غير مكتمل. حدّث إحداثيات المتجر قبل إرسال الطلب."
        );
      }

      const deliveryFee = readNumber(data, "deliveryFee") ?? 0;
      const subtotal = readNumber(data, "subtotal") ?? 0;
      const total = readNumber(data, "total") ?? subtotal + deliveryFee;
      if (
        deliveryFee < 0 || subtotal < 0 || total < 0 ||
        !Number.isFinite(deliveryFee + subtotal + total)
      ) {
        throw new HttpsError("invalid-argument", "قيم الطلب المالية غير صالحة.");
      }

      const itemsRaw = Array.isArray(data.items) ? data.items : [];
      if (itemsRaw.length > 100) {
        throw new HttpsError("invalid-argument", "عدد عناصر الطلب أكبر من الحد المسموح.");
      }
      const items = itemsRaw.map((raw) => {
        const item = (raw ?? {}) as Record<string, unknown>;
        const name = readString(item, "name", "title");
        const quantity = readNumber(item, "quantity") ?? 1;
        const price = readNumber(item, "price") ?? 0;
        if (!name || quantity <= 0 || quantity > 999 || price < 0) {
          throw new HttpsError("invalid-argument", "أحد عناصر الطلب يحتوي على بيانات غير صالحة.");
        }
        return {name: name.slice(0, 200), quantity, price};
      });

      const requestedCaptainId = readString(data, "captainId", "requestedCaptainId");
      if (requestedCaptainId && requestedCaptainId.length > 128) {
        throw new HttpsError("invalid-argument", "معرف الكابتن غير صالح.");
      }

      const merchantRef = db.collection("merchants").doc(merchantId);
      const restaurantRef = db.collection("restaurants").doc(merchantId);
      const subscriptionRef = db.collection("subscriptions").doc(merchantId);
      const capacityRef = merchantRef.collection("capacity").doc("current");
      const ordersRef = db.collection("orders");
      const merchantOrderQueries = [
        ordersRef.where("merchantId", "==", merchantId),
        ordersRef.where("restaurantId", "==", merchantId),
        ordersRef.where("userId", "==", merchantId),
      ];
      const merchantName = readString(merchantData, "name", "merchantName", "restaurantName");
      const merchantPhone = readString(merchantData, "phone", "phoneNumber", "mobile");
      const imageCandidates = [
        readString(merchantData, "logo"),
        readString(merchantData, "photoUrl"),
        readString(merchantData, "logoUrl"),
        readString(merchantData, "imageUrl"),
        readString(merchantData, "profileImageUrl"),
      ];
      const storeImage = imageCandidates.find((value) =>
        value.startsWith("https://") || value.startsWith("http://")
      ) || "";
      const storeImagePath = [
        readString(merchantData, "storagePath"),
        readString(merchantData, "profileImagePath"),
        readString(merchantData, "logoStoragePath"),
        ...imageCandidates,
      ].find((value) =>
        value.startsWith("gs://") || value.startsWith(`merchants/${merchantId}/`)
      ) || "";
      const pickupAddress = readString(merchantData, "address", "pickupAddress", "storeAddress");
      if (!merchantName || !merchantPhone || (!storeImage && !storeImagePath)) {
        throw new HttpsError("failed-precondition", "بيانات اسم التاجر أو هاتفه أو صورة المتجر غير مكتملة.");
      }

      const idempotencyKey = readString(data, "idempotencyKey");
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
        throw new HttpsError("invalid-argument", "مفتاح منع التكرار غير صالح.");
      }
      const idempotencyRef = db.collection("admin_order_idempotency").doc(idempotencyKey);
      const previousRequest = await idempotencyRef.get();
      if (previousRequest.exists) {
        const previous = previousRequest.data() ?? {};
        if (readString(previous, "merchantId") !== merchantId) {
          throw new HttpsError("permission-denied", "مفتاح الطلب مستخدم لحساب آخر.");
        }
        const previousCode = readString(previous, "orderCode");
        return {
          success: true,
          orderId: readString(previous, "orderId"),
          orderCode: previousCode,
          orderNumber: `#ELB-${previousCode}`,
          status: "pending",
          dispatchStatus: "existing",
          isReplay: true,
        };
      }

      const MAX_CODE_ATTEMPTS = 25;
      for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
        const orderCode = generateDistinctOrderCode();
        const orderRef = ordersRef.doc();
        const codeRef = db.collection("order_codes").doc(orderCode);
        try {
          await db.runTransaction(async (tx) => {
            const [
              currentMerchantSnap,
              currentRestaurantSnap,
              currentSubscriptionSnap,
              codeSnap,
              keySnap,
              merchantOrdersSnap,
              restaurantOrdersSnap,
              userOrdersSnap,
              capacitySnap,
            ] = await Promise.all([
              tx.get(merchantRef),
              tx.get(restaurantRef),
              tx.get(subscriptionRef),
              tx.get(codeRef),
              tx.get(idempotencyRef),
              tx.get(merchantOrderQueries[0]),
              tx.get(merchantOrderQueries[1]),
              tx.get(merchantOrderQueries[2]),
              tx.get(capacityRef),
            ]);
            if (keySnap.exists) {
              const previous = keySnap.data() ?? {};
              if (readString(previous, "merchantId") !== merchantId) {
                throw new HttpsError("permission-denied", "مفتاح الطلب مستخدم لحساب آخر.");
              }
              return;
            }
            if ((!currentMerchantSnap.exists && !currentRestaurantSnap.exists) || !currentSubscriptionSnap.exists) {
              throw new HttpsError("failed-precondition", "ملف التاجر أو الاشتراك غير موجود.");
            }
            const currentMerchant = currentMerchantSnap.exists
              ? currentMerchantSnap.data() ?? {}
              : currentRestaurantSnap.data() ?? {};
            const currentSubscription = currentSubscriptionSnap.data() ?? {};
            assertMerchantAndSubscriptionValid(merchantId, currentMerchant, currentSubscription, Date.now());
            if (codeSnap.exists) throw new Error("ORDER_CODE_COLLISION");

            const maxCaptains = resolveEffectiveCaptainLimit(currentMerchant, currentSubscription);
            if (maxCaptains < MIN_PACKAGE_CAPTAINS || maxCaptains > MAX_PACKAGE_CAPTAINS) {
              throw new HttpsError("failed-precondition", "باقة التاجر لا تحتوي على حد كباتن صالح (1 إلى 100).");
            }

            const activeOrderIds = new Set<string>();
            for (const snapshot of [merchantOrdersSnap, restaurantOrdersSnap, userOrdersSnap]) {
              for (const orderDoc of snapshot.docs) {
                if (!isTerminalMerchantOrderStatus(readNormalizedOrderStatus(orderDoc.data() ?? {}))) {
                  activeOrderIds.add(orderDoc.id);
                }
              }
            }
            const activeOrderCount = activeOrderIds.size;
            if (activeOrderCount >= maxCaptains) {
              throw new HttpsError(
                "resource-exhausted",
                `وصل التاجر إلى الحد المتزامن للباقة: ${activeOrderCount} من ${maxCaptains} طلبات نشطة.`
              );
            }

            const capacityVersion = readNumber(capacitySnap.data() ?? {}, "capacityVersion") ?? 0;
            const orderNumber = `#ELB-${orderCode}`;
            tx.create(codeRef, {
              code: orderCode,
              orderCode,
              orderId: orderRef.id,
              merchantId,
              createdAt: FieldValue.serverTimestamp(),
            });
            tx.create(idempotencyRef, {
              idempotencyKey,
              orderId: orderRef.id,
              orderCode,
              merchantId,
              createdAt: FieldValue.serverTimestamp(),
            });
            tx.create(orderRef, {
              orderNumber,
              orderCode,
              order_code: orderCode,
              order_codes: orderCode,
              merchantId,
              restaurantId: merchantId,
              userId: merchantId,
              merchantName,
              restaurantName: merchantName,
              storeName: merchantName,
              merchantPhone,
              storePhone: merchantPhone,
              merchantLogo: storeImage,
              merchantImageUrl: storeImage,
              storeImage,
              storeImagePath,
              merchantStoragePath: storeImagePath,
              pickupLat: pickup.lat,
              pickupLng: pickup.lng,
              restaurantLatitude: pickup.lat,
              restaurantLongitude: pickup.lng,
              pickupAddress,
              storeAddress: pickupAddress,
              deliveryAddress: deliveryAddress.slice(0, 1000),
              customerName: readString(data, "customerName").slice(0, 200),
              customerPhone: readString(data, "customerPhone").slice(0, 40),
              deliveryFee,
              delivery_fee: deliveryFee,
              subtotal,
              total,
              items,
              notes: readString(data, "notes").slice(0, 1000),
              status: "pending",
              dispatchStatus: "searching",
              dispatchAuthority: "dashboard_functions",
              createdByServerFunction: "adminCreateOrder",
              captainId: null,
              driverId: null,
              offeredCaptainId: null,
              offerGeneration: 0,
              offerExpiresAt: null,
              excludedCaptainIds: [],
              timedOutCaptainIds: [],
              requestedCaptainId: requestedCaptainId || null,
              dispatchedBy: adminUid,
              createdAt: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            });
            const reservedOrderIds = [...activeOrderIds, orderRef.id];
            tx.set(capacityRef, {
              merchantId,
              reservedOrderIds,
              activeReservationsCount: reservedOrderIds.length,
              captainLimitSnapshot: maxCaptains,
              capacityVersion: capacityVersion + 1,
              lastReservedOrderId: orderRef.id,
              updatedAt: FieldValue.serverTimestamp(),
            }, {merge: true});
          });
          const codeAfter = await codeRef.get();
          if (!codeAfter.exists) {
            const replay = await idempotencyRef.get();
            if (replay.exists) {
              const previous = replay.data() ?? {};
              const previousCode = readString(previous, "orderCode");
              return {
                success: true,
                orderId: readString(previous, "orderId"),
                orderCode: previousCode,
                orderNumber: `#ELB-${previousCode}`,
                status: "pending",
                dispatchStatus: "existing",
                isReplay: true,
              };
            }
            throw new HttpsError("aborted", "لم يتم حجز الطلب؛ أعد المحاولة.");
          }
          return {
            success: true,
            orderId: orderRef.id,
            orderCode,
            orderNumber: `#ELB-${orderCode}`,
            status: "pending",
            dispatchStatus: "searching",
            isReplay: false,
          };
        } catch (err) {
          if (err instanceof Error && err.message === "ORDER_CODE_COLLISION") continue;
          throw err;
        }
      }
      throw new HttpsError("resource-exhausted", "تعذر تخصيص كود طلب فريد بعد عدة محاولات.");
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Admin creates a new captain account through Firebase Authentication and provisions
 * a matching captains/{uid} Firestore profile in pending state.
 *
 * The operation is idempotent: a scoped idempotency key bounds retries to the same
 * Auth user and Firestore document. The captain is created with emailVerified: false,
 * isApproved: false, canReceiveOrders: false, and status: "pending" — matching the
 * Android self-registration schema. An admin must later approve the account via
 * adminApproveCaptain before it can receive orders.
 *
 * The onCaptainCreated trigger will also fire for profiles created here; it is not
 * modified and continues its audit/notification behavior.
 */
export const adminCreateCaptain = onCall(
  {region: "us-central1"},
  async (request) => {
    const service = new CaptainProvisioningServerService(
      createAdminDatabaseAdapter(getFirestore()),
      {
        getUser: (uid) =>
          getAuth().getUser(uid).then((userRecord) => ({
            uid: userRecord.uid,
            email: userRecord.email ?? null,
            emailVerified: userRecord.emailVerified,
          })),
        createUser: (params) =>
          getAuth().createUser(params).then((userRecord) => ({
            uid: userRecord.uid,
          })),
      },
      {
        now: () => Date.now(),
        sentinels: {
          serverTimestamp: () => FieldValue.serverTimestamp(),
          deleteField: () => FieldValue.delete(),
          increment: (value: number) => FieldValue.increment(value),
          arrayUnion: (...elements: unknown[]) =>
            FieldValue.arrayUnion(...elements),
        },
      }
    );

    try {
      return await service.createCaptain(
        request.auth ?? undefined,
        (request.data ?? {}) as Record<string, unknown>
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Admin dispatches an existing unassigned order to a specific eligible captain.
 * The captain receives a 60-second offer; assignment is not final until acceptance.
 */
export const adminAssignCaptain = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      await requireAdminUid(
        request.auth?.uid,
        (request.auth?.token ?? {}) as Record<string, unknown>
      );
      const data = (request.data ?? {}) as Record<string, unknown>;
      const orderId = requireOrderId(data.orderId);
      const captainId = typeof data.captainId === "string" ? data.captainId.trim() : "";
      if (!captainId || captainId.length > 128 || captainId.includes("/")) {
        throw new HttpsError("invalid-argument", "يجب تحديد كابتن صالح.");
      }
      const outcome = await service.dispatchNewOrSearchingOrder(orderId, captainId);
      if (outcome.status === "no_captains_available") {
        throw new HttpsError(
          "failed-precondition",
          "الكابتن المحدد غير متاح أو خارج الشفت أو موقعه غير حديث."
        );
      }
      if (outcome.status !== "offered") {
        throw new HttpsError(
          "failed-precondition",
          "لا يمكن تعيين كابتن لهذا الطلب في حالته الحالية."
        );
      }
      return {success: true, ...outcome};
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Admin requests an automatic server-side search for the nearest eligible captain.
 */
export const adminDispatchOrder = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      await requireAdminUid(
        request.auth?.uid,
        (request.auth?.token ?? {}) as Record<string, unknown>
      );
      const data = (request.data ?? {}) as Record<string, unknown>;
      const outcome = await service.dispatchNewOrSearchingOrder(
        requireOrderId(data.orderId)
      );
      if (outcome.status === "no_captains_available") {
        throw new HttpsError(
          "failed-precondition",
          "لا يوجد كابتن متاح حاليًا. سيستمر النظام في البحث."
        );
      }
      if (outcome.status !== "offered") {
        throw new HttpsError(
          "failed-precondition",
          "الطلب ليس متاحًا لبدء توزيع جديد."
        );
      }
      return {success: true, ...outcome};
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Admin cancellation releases any matching offer/current-order reservation.
 */
export const adminCancelOrder = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const adminUid = await requireAdminUid(
        request.auth?.uid,
        (request.auth?.token ?? {}) as Record<string, unknown>
      );
      const data = (request.data ?? {}) as Record<string, unknown>;
      const orderId = requireOrderId(data.orderId);
      const reason = readString(data, "reason").slice(0, 500);
      const db = getFirestore();
      const orderRef = db.collection("orders").doc(orderId);

      const result = await db.runTransaction(async (tx) => {
        const orderSnap = await tx.get(orderRef);
        if (!orderSnap.exists) {
          throw new HttpsError("not-found", "الطلب غير موجود.");
        }
        const order = orderSnap.data() ?? {};
        const status = readNormalizedOrderStatus(order);
        if (["delivered", "completed", "done"].includes(status)) {
          throw new HttpsError("failed-precondition", "لا يمكن إلغاء طلب تم تسليمه.");
        }
        if (["cancelled", "canceled"].includes(status)) {
          return {alreadyCancelled: true};
        }

        const offeredUid = typeof order.offeredCaptainId === "string"
          ? order.offeredCaptainId.trim()
          : "";
        const assignedUid = extractOrderCaptainUid(order);
        const captainIds = Array.from(new Set([offeredUid, assignedUid].filter(Boolean)));
        const captainRefs = captainIds.map((uid) => db.collection("captains").doc(uid));
        const captainSnaps = await Promise.all(captainRefs.map((ref) => tx.get(ref)));

        captainSnaps.forEach((snap, index) => {
          if (!snap.exists) return;
          const captain = snap.data() ?? {};
          const patch: Record<string, unknown> = {};
          if (captain.currentOrderId === orderId) {
            patch.currentOrderId = null;
            patch.activeMerchantId = FieldValue.delete();
            patch.currentMerchantId = FieldValue.delete();
            if (captain.presenceStatus === "on_trip") {
              patch.presenceStatus = "available";
            }
            if (captain.availabilityStatus === "on_trip") {
              patch.availabilityStatus = "available";
            }
          }
          if (captain.activeOfferOrderId === orderId) {
            patch.activeOfferOrderId = null;
            patch.activeOfferGeneration = null;
            patch.activeOfferExpiresAt = null;
          }
          if (Object.keys(patch).length > 0) {
            patch.updatedAt = FieldValue.serverTimestamp();
            tx.update(captainRefs[index], patch);
          }
        });

        tx.update(orderRef, {
          status: "cancelled",
          dispatchStatus: "cancelled",
          offeredCaptainId: null,
          offeredCaptainName: null,
          offerExpiresAt: null,
          cancelledAt: FieldValue.serverTimestamp(),
          cancelledBy: adminUid,
          cancellationReason: reason || "تم الإلغاء بواسطة الإدارة",
          updatedAt: FieldValue.serverTimestamp(),
        });
        return {alreadyCancelled: false};
      });

      return {success: true, orderId, ...result};
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Admin may record a missing audit timestamp only after the server-side lifecycle reached that stage.
 */
export const adminRecordOrderStageTimestamp = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      await requireAdminUid(
        request.auth?.uid,
        (request.auth?.token ?? {}) as Record<string, unknown>
      );
      const data = (request.data ?? {}) as Record<string, unknown>;
      const orderId = requireOrderId(data.orderId);
      const field = readString(data, "field");
      const allowed: Record<string, string[]> = {
        acceptedAt: ["accepted", "assigned", "arrived_at_merchant", "at_store", "picked_up", "en_route", "delivered"],
        arrivedAtMerchantAt: ["arrived_at_merchant", "at_store", "arrived", "picked_up", "en_route", "delivered"],
        pickedUpAt: ["picked_up", "order_data_entered", "awaiting_merchant_confirmation", "en_route", "delivered"],
        deliveredAt: ["delivered", "completed", "done"],
      };
      if (!Object.prototype.hasOwnProperty.call(allowed, field)) {
        throw new HttpsError("invalid-argument", "حقل التوقيت غير مسموح.");
      }

      const db = getFirestore();
      const orderRef = db.collection("orders").doc(orderId);
      const stamp = new Date();
      const iso = stamp.toISOString();
      const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(orderRef);
        if (!snap.exists) throw new HttpsError("not-found", "الطلب غير موجود.");
        const order = snap.data() ?? {};
        const status = readNormalizedOrderStatus(order);
        if (!allowed[field].includes(status)) {
          throw new HttpsError(
            "failed-precondition",
            "لا يمكن تسجيل هذا التوقيت قبل وصول الطلب إلى المرحلة المقابلة."
          );
        }
        if (order[field]) return {timestamp: order[field], alreadyRecorded: true};
        tx.update(orderRef, {
          [field]: stamp,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return {timestamp: iso, alreadyRecorded: false};
      });
      return {success: true, orderId, ...result};
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Admin confirmation of captain-submitted customer/order data.
 * Dashboard confirmation follows the same server-authoritative transition as merchant approval.
 */
/**
 * Shared server-authoritative transaction for confirming or rejecting captain-submitted
 * customer details. Admin and merchant callables keep their own authorization checks,
 * then use this exact state validation and Firestore write path.
 */
async function applyOrderCustomerDetailsDecision(params: {
  orderId: string;
  actorUid: string;
  actorRole: "admin" | "merchant";
  confirmed: boolean;
  rejectionReason?: string;
  allowMerchantRejected?: boolean;
  requireSubmittedDetails?: boolean;
}) {
  const db = getFirestore();
  const orderRef = db.collection("orders").doc(params.orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) throw new HttpsError("not-found", "الطلب غير موجود.");
    const order = snap.data() ?? {};

    if (params.actorRole === "merchant") {
      const ownerId = readString(
        order,
        "merchantId",
        "restaurantId",
        "storeId",
        "vendorId",
        "ownerId"
      );
      if (ownerId !== params.actorUid) {
        throw new HttpsError("permission-denied", "هذا الطلب لا يخص متجرك.");
      }
    }

    const status = readNormalizedOrderStatus(order);
    if (order.merchantConfirmed === true && params.confirmed && status === "en_route") {
      return {alreadyUpdated: true, status: "en_route"};
    }
    const allowedStatuses = params.allowMerchantRejected
      ? ["awaiting_merchant_confirmation", "awaiting_confirmation", "merchant_rejected"]
      : ["awaiting_merchant_confirmation", "awaiting_confirmation"];
    if (!allowedStatuses.includes(status)) {
      throw new HttpsError(
        "failed-precondition",
        params.actorRole === "admin"
          ? "الطلب ليس في انتظار تأكيد بيانات الكابتن."
          : "الطلب ليس في انتظار مراجعة بيانات العميل والإيصال."
      );
    }
    if (
      params.requireSubmittedDetails &&
      order.customerDetailsSubmitted !== true &&
      !readString(order, "receiptImagePath", "receiptImageUrl")
    ) {
      throw new HttpsError(
        "failed-precondition",
        "لا توجد بيانات مرسلة من الكابتن لاعتمادها."
      );
    }

    const now = FieldValue.serverTimestamp();
    if (params.confirmed) {
      tx.update(orderRef, {
        status: "en_route",
        merchantConfirmed: true,
        customerDetailsConfirmed: true,
        customerDetailsRejected: false,
        merchantConfirmedBy: params.actorUid,
        merchantConfirmedByRole: params.actorRole,
        confirmationSource: params.actorRole === "admin" ? "admin_dashboard" : "merchant_app",
        ...(params.actorRole === "admin" ? {adminConfirmedAt: now} : {}),
        merchantConfirmedAt: now,
        confirmedAt: now,
        rejectionReason: FieldValue.delete(),
        updatedAt: now,
      });
      return {alreadyUpdated: false, status: "en_route"};
    }

    tx.update(orderRef, {
      status: "merchant_rejected",
      merchantConfirmed: false,
      customerDetailsConfirmed: false,
      customerDetailsRejected: true,
      merchantRejectedBy: params.actorUid,
      merchantRejectedByRole: params.actorRole,
      rejectionReason: params.rejectionReason?.trim() ||
        "بيانات الإيصال أو العميل تحتاج إلى تصحيح",
      merchantRejectedAt: now,
      updatedAt: now,
    });
    return {alreadyUpdated: false, status: "merchant_rejected"};
  });
}

export const adminConfirmOrderData = onCall(
  {region: "us-central1", invoker: "public"},
  async (request) => {
    let diagnosticStage = "admin_auth";
    const orderIdForLog =
      typeof request.data?.orderId === "string"
        ? request.data.orderId.slice(0, 128)
        : "missing";
    try {
      const adminUid = await requireAdminUid(
        request.auth?.uid,
        (request.auth?.token ?? {}) as Record<string, unknown>
      );
      diagnosticStage = "validate_order_id";
      const data = (request.data ?? {}) as Record<string, unknown>;
      const orderId = requireOrderId(data.orderId);
      diagnosticStage = "read_and_validate_order";
      const result = await applyOrderCustomerDetailsDecision({
        orderId,
        actorUid: adminUid,
        actorRole: "admin",
        confirmed: true,
        requireSubmittedDetails: true,
      });
      return {
        success: true,
        orderId,
        confirmedBy: adminUid,
        confirmedByRole: "admin",
        ...result,
      };
    } catch (err) {
      const originalCode =
        err && typeof err === "object" && "code" in err
          ? String((err as {code?: unknown}).code ?? "unknown").slice(0, 80)
          : "unknown";
      const originalMessage =
        err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300);
      logger.error("adminConfirmOrderData failed", {
        diagnosticStage,
        orderId: orderIdForLog,
        uid: request.auth?.uid ?? null,
        originalCode,
        error: originalMessage,
        stack: err instanceof Error ? err.stack : undefined,
      });
      if (err instanceof HttpsError) {
        if (err.code === "internal") {
          throw new HttpsError(
            "internal",
            "تعذر تأكيد الطلب بسبب خطأ داخلي. أرسل رمز التشخيص للدعم.",
            {diagnosticCode: "ADMIN_CONFIRM_INTERNAL", diagnosticStage, originalCode}
          );
        }
        throw err;
      }
      if (err instanceof DomainHttpsError) throw mapError(err);
      throw new HttpsError(
        "internal",
        "تعذر تأكيد الطلب بسبب خطأ داخلي. أرسل رمز التشخيص للدعم.",
        {diagnosticCode: "ADMIN_CONFIRM_INTERNAL", diagnosticStage, originalCode}
      );
    }
  }
);

/**
 * Merchant approval/rejection of the captain's submitted receipt and customer details.
 */
export const merchantConfirmOrder = onCall(
  {region: "us-central1", invoker: "public"},
  async (request) => {
    try {
      const uid = request.auth?.uid;
      if (!uid) throw new HttpsError("unauthenticated", "يجب تسجيل الدخول أولاً.");
      if (request.auth?.token.email_verified !== true) {
        throw new HttpsError("permission-denied", "يجب تأكيد البريد الإلكتروني لحساب التاجر.");
      }
      const data = (request.data ?? {}) as Record<string, unknown>;
      const orderId = requireOrderId(data.orderId);
      const confirmed = data.confirmed === true;
      const rejectionReason = readString(data, "rejectionReason").slice(0, 500);
      const merchantSnap = await getFirestore().collection("merchants").doc(uid).get();
      if (!merchantSnap.exists) {
        throw new HttpsError("permission-denied", "هذا الحساب ليس حساب تاجر مسجلاً.");
      }
      const merchant = merchantSnap.data() ?? {};
      if (
        (readString(merchant, "accountType").toLowerCase() !== "merchant" &&
          readString(merchant, "role").toLowerCase() !== "merchant") ||
        !["approved", "active"].includes(readString(merchant, "status").toLowerCase())
      ) {
        throw new HttpsError("permission-denied", "حساب التاجر غير مؤهل لاعتماد الطلب.");
      }

      const result = await applyOrderCustomerDetailsDecision({
        orderId,
        actorUid: uid,
        actorRole: "merchant",
        confirmed,
        rejectionReason,
        allowMerchantRejected: true,
      });

      // Captain receives the canonical order status through its authenticated Firestore listener.
      // Do not reuse the "new_order" FCM path for merchant confirmation.
      return {success: true, orderId, ...result};
    } catch (err) {
      throw mapError(err);
    }
  }
);


/**
 * Releases a merchant's reserved package slot after an order becomes terminal.
 * The transaction checks the current order and capacity ledger so duplicate trigger
 * deliveries cannot release the same slot twice.
 */
export const onOrderCapacityReleased = onDocumentUpdated(
  {document: "orders/{orderId}", region: "us-central1", retry: true},
  async (event) => {
    const before = event.data?.before.data() as Record<string, unknown> | undefined;
    const after = event.data?.after.data() as Record<string, unknown> | undefined;
    if (!after) return;
    const beforeStatus = readNormalizedOrderStatus(before ?? {});
    const afterStatus = readNormalizedOrderStatus(after);
    if (isClosedMerchantOrderStatus(beforeStatus) || !isClosedMerchantOrderStatus(afterStatus)) return;

    const merchantId = readString(after, "merchantId", "restaurantId", "userId");
    if (!merchantId) return;

    const db = getFirestore();
    const orderId = event.params.orderId;
    const orderRef = db.collection("orders").doc(orderId);
    const capacityRef = db.collection("merchants").doc(merchantId)
      .collection("capacity").doc("current");

    await db.runTransaction(async (tx) => {
      const [orderSnap, capacitySnap] = await Promise.all([
        tx.get(orderRef),
        tx.get(capacityRef),
      ]);
      if (!orderSnap.exists || !capacitySnap.exists) return;

      const currentOrder = orderSnap.data() ?? {};
      if (
        currentOrder.capacityReleased === true ||
        !isClosedMerchantOrderStatus(readNormalizedOrderStatus(currentOrder))
      ) return;

      const capacity = capacitySnap.data() ?? {};
      const reservedIds = Array.isArray(capacity.reservedOrderIds)
        ? capacity.reservedOrderIds.map((id) => String(id)).filter(Boolean)
        : [];
      if (!reservedIds.includes(orderId)) return;

      const remainingIds = reservedIds.filter((id) => id !== orderId);
      tx.update(orderRef, {
        capacityReleased: true,
        capacityReleasedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(capacityRef, {
        reservedOrderIds: remainingIds,
        activeReservationsCount: remainingIds.length,
        capacityVersion: FieldValue.increment(1),
        lastReleasedOrderId: orderId,
        terminalStatusAtRelease: readNormalizedOrderStatus(currentOrder),
        updatedAt: FieldValue.serverTimestamp(),
      }, {merge: true});
    });
  }
);

/**
 * Trigger 1: Auto-dispatches newly created pending orders to nearest eligible captain
 * with a server-authored 60-second offer deadline + Cloud Task watchdog.
 */
export const onOrderCreatedDispatch = onDocumentCreated(
  {document: "orders/{orderId}", region: "us-central1", retry: true},
  async (event) => {
    const orderId = event.params.orderId;
    const order = event.data?.data() ?? {};
    // Dashboard Functions is the only dispatcher for trusted merchant and admin order creation.
    if (
      order.dispatchAuthority !== "dashboard_functions" ||
      !["merchantCreateOrder", "adminCreateOrder"].includes(String(order.createdByServerFunction ?? ""))
    ) {
      return;
    }
    await dispatchOrderFromEvent(orderId, "onOrderCreatedDispatch");
  }
);

/**
 * Trigger 2: Handles admin/merchant manual re-queue to searching state without looping.
 */
/**
 * Reverses a captain's delivery earning when an order document is deleted.
 *
 * The reversal is durable and idempotent: a `wallet_reversal_events/{orderId}`
 * marker is written in the same transaction as the balance changes, so trigger
 * retries and duplicate deliveries cannot apply the same reversal twice. All
 * reads happen before any write inside a single Firestore transaction.
 *
 * Captain `walletBalance` (and daily `balanceAtClose`/`closingBalance`) can
 * never become negative. Any amount that cannot be applied because the wallet
 * balance is insufficient is preserved as `unappliedAmount` on the reversal
 * event for administrator reconciliation; it is NOT treated as captain debt.
 * The original earning ledger is preserved for the audit trail.
 *
 * Statuses:
 *   - completed: balance fully reversed.
 *   - reconciliation_required: captain missing, insufficient balance, or
 *     pre-existing negative wallet balance; wallet changed as far as possible.
 *   - invalid_ledger: ledger exists but is untrusted (wrong type/amount/orderId);
 *     wallet not changed, ledger preserved for audit.
 *   - missing_ledger: no trusted delivery ledger found for the order; wallet not
 *     changed, no amount invented, recorded for manual reconciliation.
 */
export async function reverseCaptainWalletInTransaction(
  firestore: Firestore,
  transaction: Transaction,
  orderId: string,
  captainId: string
): Promise<void> {
  const reversalRef = firestore.collection("wallet_reversal_events").doc(orderId);

  // Idempotency guard: a durable reversal marker already exists for this order,
  // so retries and duplicate trigger deliveries are no-ops.
  const reversalSnapshot = await transaction.get(reversalRef);
  if (reversalSnapshot.exists) return;

  // No valid captain reference: record a durable audit event without touching
  // any wallet or aggregate. Idempotent via the marker.
  if (!captainId) {
    await transaction.set(reversalRef, {
      orderId,
      captainId: null,
      status: "missing_captain_reference",
      appliedWalletAmount: 0,
      unappliedAmount: 0,
      amountKnown: false,
      missingCaptainReference: true,
      reconciliationReason: "order_has_no_valid_captain_reference",
      createdAt: FieldValue.serverTimestamp(),
    }, {merge: true});
    logger.error("Deleted order has no valid captain reference; wallet was not changed.", {
      orderId,
    });
    return;
  }

  const captainRef = firestore.collection("captains").doc(captainId);
  const ledgerRef = captainRef.collection("transactions").doc("delivery_" + orderId);
  const ledgerSnapshot = await transaction.get(ledgerRef);
  if (!ledgerSnapshot.exists) {
    // No trusted delivery ledger exists for this deleted order. Do not invent an
    // amount, do not change any balance, and do not delete anything. Record a
    // durable missing_ledger event so an administrator can reconcile manually.
    // The marker makes retries idempotent: subsequent deliveries are no-ops.
    await transaction.set(reversalRef, {
      orderId,
      captainId,
      // لا يُسجل amount عند غياب السجل: لا يوجد مبلغ موثوق، ولا يُخترع صفر كقيمة فعلية.
      currency: "EGP",
      dayKey: "",
      monthKey: "",
      status: "missing_ledger",
      appliedWalletAmount: 0,
      unappliedAmount: 0,
      amountKnown: false,
      missingLedger: true,
      reconciliationReason: "missing_delivery_ledger",
      createdAt: FieldValue.serverTimestamp(),
    }, {merge: true});
    logger.error("Deleted order has no captain delivery ledger; wallet was not changed.", {
      orderId, captainId,
    });
    return;
  }

  const ledger = ledgerSnapshot.data() ?? {};
  const amount = Number(ledger.amount);
  const currency = typeof ledger.currency === "string" ? ledger.currency : "EGP";
  const dayKey = typeof ledger.dayKey === "string" ? ledger.dayKey : "";
  const monthKey = typeof ledger.monthKey === "string"
    ? ledger.monthKey
    : (dayKey ? dayKey.slice(0, 7) : "");

  // Validate the trusted ledger before any balance change.
  if (
    ledger.type !== "delivery_earning" ||
    ledger.orderId !== orderId ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    await transaction.set(reversalRef, {
      orderId,
      captainId,
      amount,
      currency,
      dayKey,
      monthKey,
      status: "invalid_ledger",
      appliedWalletAmount: 0,
      unappliedAmount: 0,
      reconciliationReason: "invalid_or_missing_ledger_fields",
      createdAt: FieldValue.serverTimestamp(),
    }, {merge: true});
    logger.error("Deleted order has an invalid captain delivery ledger; wallet was not changed.", {
      orderId, captainId, ledgerType: ledger.type,
    });
    return;
  }

  const dailyWalletRef = dayKey
    ? captainRef.collection("daily_wallets").doc(dayKey)
    : undefined;
  const monthlyWalletRef = monthKey
    ? captainRef.collection("monthly_wallets").doc(monthKey)
    : undefined;
  const [captainSnapshot, dailyWalletSnapshot, monthlyWalletSnapshot] = await Promise.all([
    transaction.get(captainRef),
    dailyWalletRef ? transaction.get(dailyWalletRef) : Promise.resolve(undefined),
    monthlyWalletRef ? transaction.get(monthlyWalletRef) : Promise.resolve(undefined),
  ]);

  const missingReasons: string[] = [];
  let appliedWalletAmount = 0;
  let unappliedAmount = amount;
  let newWalletBalance = 0;
  let captainBalanceAnomaly = false;
  let captainUpdated = false;

  if (captainSnapshot.exists) {
    const captain = captainSnapshot.data() ?? {};
    const currentBalance = Number(captain.walletBalance ?? 0);
    const currentOrders = Number(captain.totalOrdersCount ?? 0);
    const sanitizedBalance = Number.isFinite(currentBalance) ? currentBalance : 0;
    // Normalize a pre-existing negative balance to zero and record the anomaly.
    if (sanitizedBalance < 0) {
      captainBalanceAnomaly = true;
    }
    appliedWalletAmount = Math.min(Math.max(0, sanitizedBalance), amount);
    unappliedAmount = amount - appliedWalletAmount;
    newWalletBalance = Math.max(0, sanitizedBalance - amount);
    transaction.update(captainRef, {
      walletBalance: newWalletBalance,
      totalOrdersCount: Math.max(0, (Number.isFinite(currentOrders) ? currentOrders : 0) - 1),
      updatedAt: FieldValue.serverTimestamp(),
    });
    captainUpdated = true;
  } else {
    missingReasons.push("captain_document_missing");
  }

  // Daily wallet aggregate: never fabricate history, never go negative.
  let dailyUpdated = false;
  if (dailyWalletRef && dailyWalletSnapshot?.exists) {
    const daily = dailyWalletSnapshot.data() ?? {};
    const dailyUpdate: Record<string, unknown> = {
      totalEarnings: Math.max(0, (Number(daily.totalEarnings) || 0) - amount),
      deliveredOrdersCount: Math.max(0, (Number(daily.deliveredOrdersCount) || 0) - 1),
      updatedAt: FieldValue.serverTimestamp(),
    };
    for (const field of ["balanceAtClose", "closingBalance"]) {
      if (typeof daily[field] === "number") {
        // Reverse the earning from the historical close balance, but never
        // let it go negative (a reversed earning is not captain debt).
        dailyUpdate[field] = Math.max(0, daily[field] - amount);
      }
    }
    transaction.update(dailyWalletRef, dailyUpdate);
    dailyUpdated = true;
  } else if (dayKey) {
    // Missing aggregate is not a reversal failure: we never fabricate history.
  }

  // Monthly wallet aggregate: never fabricate history, never go negative.
  let monthlyUpdated = false;
  if (monthlyWalletRef && monthlyWalletSnapshot?.exists) {
    const monthly = monthlyWalletSnapshot.data() ?? {};
    const monthlyUpdate: Record<string, unknown> = {
      totalEarnings: Math.max(0, (Number(monthly.totalEarnings) || 0) - amount),
      deliveredOrdersCount: Math.max(0, (Number(monthly.deliveredOrdersCount) || 0) - 1),
      updatedAt: FieldValue.serverTimestamp(),
      lastCorrectionAt: FieldValue.serverTimestamp(),
    };
    // Keep the persisted archive snapshot aligned when a deleted order is
    // reversed after month close; the original month remains the correction target.
    if (typeof monthly.archivedTotalEarnings === "number") {
      monthlyUpdate.archivedTotalEarnings = Math.max(
        0,
        monthly.archivedTotalEarnings - amount
      );
    }
    if (typeof monthly.archivedDeliveredOrdersCount === "number") {
      monthlyUpdate.archivedDeliveredOrdersCount = Math.max(
        0,
        monthly.archivedDeliveredOrdersCount - 1
      );
    }
    transaction.update(monthlyWalletRef, monthlyUpdate);
    monthlyUpdated = true;
  } else if (monthKey) {
    // Missing aggregate is not a reversal failure: we never fabricate history.
  }

  // Determine reversal status.
  const reasons = [...missingReasons];
  if (captainBalanceAnomaly) reasons.push("preexisting_negative_wallet_balance");
  if (unappliedAmount > 0) reasons.push("insufficient_wallet_balance");

  let status: "completed" | "reconciliation_required" | "invalid_ledger" | "missing_ledger" = "completed";
  if (!captainUpdated) status = "reconciliation_required";
  else if (unappliedAmount > 0) status = "reconciliation_required";

    // Durable reversal marker. Written in the same transaction as the balance
    // changes so retries cannot apply the reversal twice. The original earning
    // ledger is archived inside this event (originalLedger) and then deleted
    // atomically in the same transaction, so the archive is guaranteed complete
    // before the active ledger is removed. The dashboard cannot double-count the
    // earning because the active `delivery_{orderId}` ledger no longer exists.
    const originalLedger: Record<string, unknown> = {};
    for (const field of [
      "orderId", "captainId", "type", "amount", "currency",
      "dayKey", "monthKey", "grossDeliveryFee", "platformCommission",
      "createdAt", "orderNumber", "merchantId",
    ]) {
      if (ledger[field] !== undefined) {
        originalLedger[field] = ledger[field];
      }
    }

    const reversalEvent: Record<string, unknown> = {
      orderId,
      captainId,
      amount,
      currency,
      dayKey,
      monthKey,
      status,
      appliedWalletAmount,
      unappliedAmount,
      originalLedger,
      captainMissing: !captainUpdated,
      dailyMissing: !dailyUpdated && Boolean(dayKey),
      monthlyMissing: !monthlyUpdated && Boolean(monthKey),
      captainBalanceAnomaly,
      createdAt: FieldValue.serverTimestamp(),
    };
  if (reasons.length > 0) {
    reversalEvent.reconciliationReason = reasons.join("; ");
  }
  await transaction.set(reversalRef, reversalEvent, {merge: true});

  // The original earning ledger is deleted only after its complete archive has
  // been written to the reversal event in the same atomic transaction. This
  // prevents the dashboard from double-counting the earning while preserving
  // the full audit trail in wallet_reversal_events/{orderId}.
  if (captainUpdated) {
    transaction.delete(ledgerRef);
  }
  logger.info("Reversed captain delivery earning after order deletion.", {
    orderId, captainId, amount, appliedWalletAmount, unappliedAmount, status, dayKey, monthKey,
  });
}

export const onOrderDeletedReverseCaptainWallet = onDocumentDeleted(
  {document: "orders/{orderId}", region: "us-central1", retry: true},
  async (event) => {
    const order = event.data?.data() as Record<string, unknown> | undefined;
    if (!order) return;

    const captainId = extractOrderCaptainUid(order);
    const orderId = event.params.orderId;
    const firestore = getFirestore();
    const reversalRef = firestore.collection("wallet_reversal_events").doc(orderId);

    await firestore.runTransaction(async (transaction) => {
      // Idempotency guard: a durable reversal marker already exists for this order,
      // so retries and duplicate trigger deliveries are no-ops.
      const reversalSnapshot = await transaction.get(reversalRef);
      if (reversalSnapshot.exists) return;

      // No valid captain reference on the deleted order: record a durable audit
      // event without touching any wallet or aggregate. Idempotent via the marker.
      if (!captainId) {
        await transaction.set(reversalRef, {
          orderId,
          captainId: null,
          status: "missing_captain_reference",
          appliedWalletAmount: 0,
          unappliedAmount: 0,
          amountKnown: false,
          missingCaptainReference: true,
          reconciliationReason: "order_has_no_valid_captain_reference",
          createdAt: FieldValue.serverTimestamp(),
        }, {merge: true});
        logger.error("Deleted order has no valid captain reference; wallet was not changed.", {
          orderId,
        });
        return;
      }

      await reverseCaptainWalletInTransaction(firestore, transaction, orderId, captainId);
    });
  }
);
export const onOrderUpdatedDispatch = onDocumentUpdated(
  {document: "orders/{orderId}", region: "us-central1", retry: true},
  async (event) => {
    const after = event.data?.after.data() as Record<string, unknown> | undefined;
    const before = event.data?.before.data() as Record<string, unknown> | undefined;
    if (!after || !before) return;

    const afterStatus = readNormalizedOrderStatus(after);
    const afterDispatch = String(after.dispatchStatus ?? "").toLowerCase();
    const beforeDispatch = String(before.dispatchStatus ?? "").toLowerCase();
    const afterOffered = String(after.offeredCaptainId ?? "").trim();

    if (
      after.dispatchAuthority === "dashboard_functions" &&
      ["merchantCreateOrder", "adminCreateOrder"].includes(String(after.createdByServerFunction ?? "")) &&
      (afterStatus === "pending" || afterStatus === "searching") &&
      afterDispatch === "searching" &&
      beforeDispatch !== "searching" &&
      !afterOffered
    ) {
      await dispatchOrderFromEvent(event.params.orderId, "onOrderUpdatedDispatch");
    }
  }
);


/**
 * Sends merchant-facing system push notifications for server-authored order lifecycle events.
 * A deterministic event ledger makes Firestore trigger retries idempotent. The merchant token
 * is read only from merchants/{merchantId}; captain/admin tokens are never used here.
 */
export const onMerchantOrderNotification = onDocumentWritten(
  {document: "orders/{orderId}", region: "us-central1", retry: true},
  async (event) => {
    const after = event.data?.after.exists
      ? event.data.after.data() as Record<string, unknown>
      : undefined;
    if (!after) return;
    const before = event.data?.before.exists
      ? event.data.before.data() as Record<string, unknown>
      : undefined;
    const merchantId = readString(after, "merchantId", "restaurantId", "storeId", "userId");
    if (!merchantId) return;

    const beforeStatus = before ? readNormalizedOrderStatus(before) : "";
    const afterStatus = readNormalizedOrderStatus(after);
    const receiptBefore = before
      ? readString(before, "receiptImagePath", "receiptImageUrl", "receiptPath", "receiptUrl")
      : "";
    const receiptAfter = readString(after, "receiptImagePath", "receiptImageUrl", "receiptPath", "receiptUrl");
    const detailsConfirmedBefore = before?.customerDetailsConfirmed === true || before?.merchantConfirmed === true;
    const detailsConfirmedAfter = after.customerDetailsConfirmed === true || after.merchantConfirmed === true;

    let type = "";
    let title = "";
    let body = "";
    const orderCode = readString(after, "orderCode", "orderNumber", "code") || event.params.orderId;
    const orderLabel = orderCode.startsWith("#") ? orderCode : "#" + orderCode;

    if (!before) {
      type = "ORDER_CREATED";
      title = "تم استلام طلب التوصيل";
      body = `تم تسجيل طلب التوصيل ${orderLabel} بنجاح، وجارٍ البحث عن كابتن.`;
    } else if (afterStatus !== beforeStatus) {
      switch (afterStatus) {
      case "accepted":
      case "assigned":
        type = "ORDER_CAPTAIN_ACCEPTED";
        title = "الكابتن قبل طلبك";
        body = `قبل أحد الكباتن طلب التوصيل ${orderLabel} وسيبدأ متابعة الاستلام.`;
        break;
      case "arrived_at_merchant":
      case "captain_arrived":
        type = "CAPTAIN_ARRIVED";
        title = "الكابتن وصل إلى المطعم";
        body = `وصل الكابتن لاستلام الطلب ${orderLabel}.`;
        break;
      case "picked_up":
      case "pickedup":
        type = "ORDER_PICKED_UP";
        title = "تم استلام الطلب من المطعم";
        body = `استلم الكابتن الطلب ${orderLabel} وهو في طريقه للتوصيل.`;
        break;
      case "awaiting_merchant_confirmation":
      case "awaiting_confirmation":
        type = "RECEIPT_SUBMITTED";
        title = "تم إرسال إيصال وبيانات الطلب";
        body = `أرسل الكابتن إيصال وبيانات العميل للطلب ${orderLabel}. يرجى مراجعتها داخل التطبيق.`;
        break;
      case "merchant_confirmed":
      case "confirmed":
      case "out_for_delivery":
      case "en_route":
      case "delivering":
        type = "ORDER_DETAILS_CONFIRMED";
        title = "تم تأكيد بيانات الطلب";
        body = `تم تأكيد بيانات الطلب ${orderLabel}.`;
        break;
      case "merchant_rejected":
        type = "ORDER_DETAILS_REJECTED";
        title = "الطلب يحتاج إلى مراجعة";
        body = `تم رفض بيانات الطلب ${orderLabel}. افتح التطبيق لمراجعة السبب.`;
        break;
      case "delivered":
      case "completed":
      case "done":
        type = "ORDER_DELIVERED";
        title = "تم توصيل الطلب";
        body = `تم إكمال توصيل الطلب ${orderLabel} بنجاح.`;
        break;
      case "cancelled":
      case "canceled":
      case "rejected":
        type = "ORDER_CANCELLED";
        title = "تم إلغاء الطلب";
        body = `تم إلغاء طلب التوصيل ${orderLabel}.`;
        break;
      default:
        break;
      }
    } else if (receiptAfter && receiptAfter !== receiptBefore) {
      type = "RECEIPT_SUBMITTED";
      title = "تم إرسال إيصال وبيانات الطلب";
      body = `أرسل الكابتن إيصالاً جديداً للطلب ${orderLabel}. يرجى مراجعته داخل التطبيق.`;
    } else if (!detailsConfirmedBefore && detailsConfirmedAfter) {
      type = "ORDER_DETAILS_CONFIRMED";
      title = "تم تأكيد بيانات الطلب";
      body = `تم تأكيد بيانات الطلب ${orderLabel}.`;
    }
    if (!type) return;

    const db = getFirestore();
    const eventKey = createHash("sha256")
      .update(`merchant_order:${event.id}:${event.params.orderId}:${type}`, "utf8")
      .digest("hex");
    const deliveryRef = db.collection("merchant_notification_delivery").doc(eventKey);
    const merchantRef = db.collection("merchants").doc(merchantId);
    const [deliverySnap, merchantSnap] = await Promise.all([deliveryRef.get(), merchantRef.get()]);
    if (deliverySnap.exists && deliverySnap.get("status") === "sent") return;
    if (!merchantSnap.exists) {
      logger.warn("Skipping merchant order push: merchant document missing", {merchantId, orderId: event.params.orderId});
      return;
    }
    const token = readString(merchantSnap.data() ?? {}, "fcmToken", "pushToken").trim();
    if (!token) {
      await deliveryRef.set({
        eventKey, merchantId, orderId: event.params.orderId, type,
        status: "skipped_no_token", createdAt: FieldValue.serverTimestamp(),
      }, {merge: true});
      return;
    }
    await deliveryRef.set({
      eventKey, merchantId, orderId: event.params.orderId, type,
      status: "pending", updatedAt: FieldValue.serverTimestamp(),
    }, {merge: true});

    try {
      await getMessaging().send({
        token,
        notification: {title, body},
        data: {
          type,
          eventId: eventKey,
          dedupeKey: eventKey,
          orderId: event.params.orderId,
          merchantId,
          title,
          body,
        },
        android: {
          priority: "high",
          notification: {channelId: "merchant_orders_channel", sound: "default"},
        },
      });
      await deliveryRef.set({
        status: "sent",
        sentAt: FieldValue.serverTimestamp(),
      }, {merge: true});
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        ? String((error as {code?: unknown}).code ?? "")
        : "";
      if (code === "messaging/registration-token-not-registered" ||
          code === "messaging/invalid-registration-token") {
        await merchantRef.update({
          fcmToken: FieldValue.delete(),
          fcmTokenInvalidAt: FieldValue.serverTimestamp(),
        });
        await deliveryRef.set({
          status: "invalid_token",
          errorCode: code,
          failedAt: FieldValue.serverTimestamp(),
        }, {merge: true});
        return;
      }
      logger.error("Merchant order push failed; trigger will retry", {
        merchantId, orderId: event.params.orderId, type, error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
);


/**
 * Sends one reminder three days before a merchant subscription ends.
 * The deterministic delivery ledger prevents repeat reminders on later daily runs.
 */
export const notifyMerchantsSubscriptionExpiringSoon = onSchedule(
  {schedule: "0 9 * * *", timeZone: "Africa/Cairo", region: "us-central1", retryCount: 2},
  async () => {
    const now = Date.now();
    const reminderWindowEnd = now + 3 * 24 * 60 * 60 * 1000;
    const subscriptions = await getFirestore()
      .collection("subscriptions")
      .where("endDateMs", ">", now)
      .where("endDateMs", "<=", reminderWindowEnd)
      .limit(500)
      .get();

    for (const subscriptionDoc of subscriptions.docs) {
      const merchantId = readString(subscriptionDoc.data(), "merchantId") || subscriptionDoc.id;
      if (!merchantId) continue;
      const merchantRef = getFirestore().collection("merchants").doc(merchantId);
      const merchantSnap = await merchantRef.get();
      if (!merchantSnap.exists) continue;
      const merchant = merchantSnap.data() ?? {};
      const status = readString(subscriptionDoc.data(), "status", "subscriptionStatus").toLowerCase();
      if (status && !["active", "approved"].includes(status)) continue;

      const endDateMs = readNumber(subscriptionDoc.data(), "endDateMs") ?? 0;
      const reminderId = `subscription_expiring_${merchantId}_${endDateMs}`;
      const deliveryRef = getFirestore().collection("merchant_notification_delivery")
        .doc(createHash("sha256").update(reminderId, "utf8").digest("hex"));
      const deliverySnap = await deliveryRef.get();
      if (deliverySnap.exists && deliverySnap.get("status") === "sent") continue;

      const token = readString(merchant, "fcmToken", "pushToken").trim();
      if (!token) {
        await deliveryRef.set({
          merchantId, type: "SUBSCRIPTION_EXPIRING_SOON",
          status: "skipped_no_token", createdAt: FieldValue.serverTimestamp(),
        }, {merge: true});
        continue;
      }

      const title = "تنبيه: اشتراكك على وشك الانتهاء";
      const endDate = readString(subscriptionDoc.data(), "endDate", "subscriptionEndDate") ||
        new Date(endDateMs).toLocaleDateString("en-CA", {timeZone: "Africa/Cairo"});
      const body = `تنتهي باقتك الحالية في ${endDate}. جدّد الاشتراك لتجنب توقف استقبال الطلبات.`;
      await deliveryRef.set({
        merchantId, type: "SUBSCRIPTION_EXPIRING_SOON",
        status: "pending", updatedAt: FieldValue.serverTimestamp(),
      }, {merge: true});
      try {
        await getMessaging().send({
          token,
          notification: {title, body},
          data: {
            type: "SUBSCRIPTION_EXPIRING_SOON",
            eventId: reminderId,
            dedupeKey: reminderId,
            merchantId,
            title,
            body,
          },
          android: {
            priority: "high",
            notification: {channelId: "subscription_sync_channel", sound: "default"},
          },
        });
        await deliveryRef.set({
          status: "sent", sentAt: FieldValue.serverTimestamp(),
        }, {merge: true});
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error
          ? String((error as {code?: unknown}).code ?? "")
          : "";
        if (code === "messaging/registration-token-not-registered" ||
            code === "messaging/invalid-registration-token") {
          await merchantRef.update({fcmToken: FieldValue.delete()});
          await deliveryRef.set({status: "invalid_token", errorCode: code}, {merge: true});
          continue;
        }
        logger.error("Subscription expiry reminder failed", {
          merchantId, error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    }
  }
);

async function allowCaptainDispatchRetry(captainId: string): Promise<boolean> {
  const ref = getFirestore().collection("dispatch_retry_cooldowns").doc(captainId);
  const nowMs = Date.now();
  return getFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const lastAttemptAtMs = readNumber(snap.data() ?? {}, "lastAttemptAtMs") ?? 0;
    if (nowMs - lastAttemptAtMs < 30_000) return false;
    tx.set(ref, {
      lastAttemptAtMs: nowMs,
      updatedAt: FieldValue.serverTimestamp(),
    }, {merge: true});
    return true;
  });
}

async function retryQueuedDashboardOrders(): Promise<void> {
  const queued = await getFirestore()
    .collection("orders")
    .where("dispatchStatus", "==", "no_captains_available")
    .limit(50)
    .get();
  const toMillis = (value: unknown): number => {
    if (value && typeof value === "object" && "toMillis" in value &&
      typeof (value as {toMillis?: unknown}).toMillis === "function") {
      return (value as {toMillis: () => number}).toMillis();
    }
    if (typeof value === "string") return Date.parse(value) || 0;
    if (typeof value === "number") return value;
    return 0;
  };
  const pending = queued.docs
    .filter((doc) =>
      doc.get("dispatchAuthority") === "dashboard_functions" &&
      ["pending", "searching"].includes(readNormalizedOrderStatus(doc.data() ?? {}))
    )
    .sort((a, b) => toMillis(a.get("createdAt")) - toMillis(b.get("createdAt")));

  for (const orderDoc of pending) {
    const outcome = await service.dispatchNewOrSearchingOrder(orderDoc.id);
    // One queue item per trigger prevents notification storms when no eligible captain exists.
    if (outcome.status === "offered" || outcome.status === "no_captains_available") break;
  }
}

/**
 * Retry queued orders when a captain becomes available or receives a fresh GPS location.
 * GPS updates are throttled per captain to avoid repeatedly scanning the queue.
 */
export const retryNoCaptainOrdersWhenCaptainAvailable = onDocumentUpdated(
  {document: "captains/{captainId}", region: "us-central1", retry: true},
  async (event) => {
    const before = event.data?.before.data() as Record<string, unknown> | undefined;
    const after = event.data?.after.data() as Record<string, unknown> | undefined;
    if (!after || !isCaptainReadyForDispatch(after)) return;

    const becameAvailable = !isCaptainReadyForDispatch(before);
    const beforeCoordinates = before ? extractCoordinates(before) : null;
    const afterCoordinates = extractCoordinates(after);
    const beforeLocationTime = before ? parseTimestampMs(before.lastLocationUpdate) : 0;
    const afterLocationTime = parseTimestampMs(after.lastLocationUpdate);
    const nowMs = Date.now();
    const wasLocationFresh =
      beforeLocationTime > 0 && nowMs - beforeLocationTime <= MAX_LOCATION_AGE_MS;
    const isLocationFresh =
      afterLocationTime > 0 && nowMs - afterLocationTime <= MAX_LOCATION_AGE_MS;
    const locationBecameFresh =
      !!afterCoordinates && isLocationFresh && (!beforeCoordinates || !wasLocationFresh);
    if (!becameAvailable && !locationBecameFresh) return;

    const captainId = event.params.captainId;
    if (!await allowCaptainDispatchRetry(captainId)) return;
    await retryQueuedDashboardOrders();
  }
);

/**
 * A captain can become eligible by entering an active scheduled shift even when
 * their online/presence fields did not change. Re-check the queue on schedule writes.
 */
export const retryNoCaptainOrdersWhenCaptainScheduleChanges = onDocumentWritten(
  {document: "captain_schedules/{captainId}", region: "us-central1", retry: true},
  async (event) => {
    if (!event.data?.after.exists) return;
    const captainId = event.params.captainId;
    const captainSnap = await getFirestore().collection("captains").doc(captainId).get();
    if (!isCaptainReadyForDispatch(captainSnap.data() as Record<string, unknown> | undefined)) return;
    if (!await allowCaptainDispatchRetry(captainId)) return;
    await retryQueuedDashboardOrders();
  }
);

/**
 * Task Worker: Enforces the server-side 60-second offer expiry window and
 * reassigns to the next nearest eligible captain atomically.
 */
export const reassignOrderOffer = onTaskDispatched(
  {
    region: "us-central1",
    retryConfig: {
      maxAttempts: 3,
      minBackoffSeconds: 5,
    },
    rateLimits: {
      maxConcurrentDispatches: 20,
    },
  },
  async (req) => {
    const payload = (req.data ?? {}) as ReassignTaskPayload;
    try {
      await service.handleReassignOfferTask(payload);
    } catch (err) {
      logger.error("Error in reassignOrderOffer task", {
        orderId: payload?.orderId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }
);


/**
 * Recovery sweep: Cloud Tasks is the primary 60-second watchdog; this scheduled
 * fallback repairs expired offers if task enqueueing or task execution is unavailable.
 */
export const sweepExpiredOrderOffers = onSchedule(
  {
    schedule: "every 1 minutes",
    timeZone: "Africa/Cairo",
    region: "us-central1",
    maxInstances: 1,
  },
  async () => {
    try {
      const processed = await service.sweepExpiredOffers(100);
      const redispatched = await service.retryOrdersWithExpiredExclusions(20);
      logger.info("Expired-order offer recovery sweep completed", {processed, redispatched});
    } catch (err) {
      logger.error("Expired-order offer recovery sweep failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }
);

/**
 * Callable 8a: Merchant submits (or resubmits) a manual Vodafone Cash subscription request.
 * Validates auth, merchant ownership, official server package/price/duration, Storage receipt,
 * and prevents duplicates. Always creates/updates in pending_review without activating subscription.
 */
export const submitManualSubscriptionRequest = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await manualSubService.submitManualSubscriptionRequest(
        request.auth
          ? {
            uid: request.auth.uid,
            token: request.auth.token as Record<string, unknown>,
          }
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Callable 8: Server-authoritative approval of a manual Vodafone Cash subscription request.
 * Atomically approves the request, activates subscriptions/{merchantId} & merchants/{merchantId},
 * creates a single financial record in payments/, writes operation_logs, and notifies the merchant.
 */
export const approveManualSubscriptionRequest = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await manualSubService.approveManualSubscriptionRequest(
        request.auth
          ? {
            uid: request.auth.uid,
            token: request.auth.token as Record<string, unknown>,
          }
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Callable 9: Server-authoritative rejection of a manual Vodafone Cash subscription request.
 * Records rejection reason and notifies the merchant without activating any subscription.
 */
export const rejectManualSubscriptionRequest = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await manualSubService.rejectManualSubscriptionRequest(
        request.auth
          ? {
            uid: request.auth.uid,
            token: request.auth.token as Record<string, unknown>,
          }
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Callable 10: Admin requests the merchant to re-upload a clearer Vodafone Cash receipt.
 * Sets status to resubmission_required and preserves previous receipt attempts & audit history.
 */
export const requestSubscriptionReceiptResubmission = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await manualSubService.requestSubscriptionReceiptResubmission(
        request.auth
          ? {
            uid: request.auth.uid,
            token: request.auth.token as Record<string, unknown>,
          }
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Compatibility alias for requestSubscriptionReceiptResubmission.
 */
export const requestManualSubscriptionResubmission =
  requestSubscriptionReceiptResubmission;

/**
 * Callable 11: Master-Admin-only update of Vodafone Cash wallet number, official pricing, and duration.
 */
export const updateManualSubscriptionSettings = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await manualSubService.updateManualSubscriptionSettings(
        request.auth
          ? {
            uid: request.auth.uid,
            token: request.auth.token as Record<string, unknown>,
          }
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Admin-only callable used by the general Subscriptions dashboard.
 * Creates, edits, renews, suspends, reactivates or cancels the canonical merchant subscription.
 */
export const adminManageMerchantSubscription = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await manualSubService.manageMerchantSubscription(
        request.auth
          ? {uid: request.auth.uid, token: request.auth.token as Record<string, unknown>}
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Admin-only callable to record a manual payment in the central financial ledger.
 * Uses an idempotency key to prevent duplicate records, and atomically activates/renews
 * subscriptions/{merchantId} + merchants/{merchantId} ONLY when explicitly linked to a paid package.
 */
export const recordManualPayment = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await manualSubService.recordManualPayment(
        request.auth
          ? {uid: request.auth.uid, token: request.auth.token as Record<string, unknown>}
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Trigger 3: Notifies admins whenever a merchant submits a new manual subscription request.
 */
export const onManualSubscriptionRequestCreated = onDocumentCreated(
  {document: "manual_subscription_requests/{requestId}", region: "us-central1", retry: true},
  async (event) => {
    const requestId = event.params.requestId;
    const data = event.data?.data() as Record<string, unknown> | undefined;
    if (!data) return;
    try {
      await manualSubService.handleNewManualSubscriptionRequest(requestId, data);
    } catch (err) {
      logger.error("Failed to process new manual subscription request alert", {
        requestId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }
);

/**
 * Captain Moderation Callables: server-authoritative approval, rejection,
 * temporary suspension, reactivation, and permanent blocking.
 */
export const adminApproveCaptain = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await captainApprovalService.approveCaptain(
        request.auth
          ? {uid: request.auth.uid, token: request.auth.token as Record<string, unknown>}
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

export const adminRejectCaptain = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await captainApprovalService.rejectCaptain(
        request.auth
          ? {uid: request.auth.uid, token: request.auth.token as Record<string, unknown>}
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

export const adminSuspendCaptain = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await captainApprovalService.suspendCaptain(
        request.auth
          ? {uid: request.auth.uid, token: request.auth.token as Record<string, unknown>}
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

export const adminReactivateCaptain = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await captainApprovalService.reactivateCaptain(
        request.auth
          ? {uid: request.auth.uid, token: request.auth.token as Record<string, unknown>}
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

export const adminBlockCaptain = onCall(
  {region: "us-central1"},
  async (request) => {
    try {
      const payload = (request.data ?? {}) as Record<string, unknown>;
      return await captainApprovalService.blockCaptain(
        request.auth
          ? {uid: request.auth.uid, token: request.auth.token as Record<string, unknown>}
          : undefined,
        payload
      );
    } catch (err) {
      throw mapError(err);
    }
  }
);

/**
 * Trigger 4: Notifies admins and logs initial registration when a new captain signs up.
 */
export const onCaptainCreated = onDocumentCreated(
  {document: "captains/{captainId}", region: "us-central1", retry: true},
  async (event) => {
    const captainId = event.params.captainId;
    const data = event.data?.data() as Record<string, unknown> | undefined;
    if (!data) return;
    try {
      await captainApprovalService.handleNewCaptainCreated(captainId, data);
    } catch (err) {
      logger.error("Failed to process new captain registration alert", {
        captainId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }
);

