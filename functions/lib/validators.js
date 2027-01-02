"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ACTIVE_ORDER_STATUSES = exports.ADMIN_EMAIL_ALLOWLIST = exports.MASTER_ADMIN_EMAILS = exports.MAX_PACKAGE_CAPTAINS = exports.MIN_PACKAGE_CAPTAINS = exports.MAX_LOCATION_AGE_MS = void 0;
exports.evaluateVerifiedAdminAccess = evaluateVerifiedAdminAccess;
exports.formatYmdUtc = formatYmdUtc;
exports.parseYmdStartUtc = parseYmdStartUtc;
exports.parseYmdEndUtc = parseYmdEndUtc;
exports.computeUnifiedSubscriptionWindow = computeUnifiedSubscriptionWindow;
exports.resolveEffectiveCaptainLimit = resolveEffectiveCaptainLimit;
exports.resolveCanonicalPlanIdentifier = resolveCanonicalPlanIdentifier;
exports.readString = readString;
exports.readNumber = readNumber;
exports.parseTimestampMs = parseTimestampMs;
exports.isPlaceholderOrUnassigned = isPlaceholderOrUnassigned;
exports.isEligibleCaptainIdentity = isEligibleCaptainIdentity;
exports.resolveCaptainAccountStatus = resolveCaptainAccountStatus;
exports.extractCoordinates = extractCoordinates;
exports.haversineDistanceKm = haversineDistanceKm;
exports.assertCaptainOperationalForOrder = assertCaptainOperationalForOrder;
exports.isCaptainCandidateBaseEligible = isCaptainCandidateBaseEligible;
exports.extractOrderCaptainUid = extractOrderCaptainUid;
exports.readStringList = readStringList;
exports.readNormalizedOrderStatus = readNormalizedOrderStatus;
exports.isTerminalMerchantOrderStatus = isTerminalMerchantOrderStatus;
exports.resolveEffectiveOrderStatus = resolveEffectiveOrderStatus;
exports.isTruthyFlag = isTruthyFlag;
exports.isOrderStatusOpenForAccept = isOrderStatusOpenForAccept;
exports.isOrderStatusBlockingActiveTrip = isOrderStatusBlockingActiveTrip;
exports.requireValidOrderId = requireValidOrderId;
exports.assertMerchantAndSubscriptionValid = assertMerchantAndSubscriptionValid;
const types_js_1 = require("./types.js");
exports.MAX_LOCATION_AGE_MS = 30 * 60 * 1000; // 30 minutes
exports.MIN_PACKAGE_CAPTAINS = 1;
exports.MAX_PACKAGE_CAPTAINS = 100;
exports.MASTER_ADMIN_EMAILS = new Set([
    "moamen.elsayed.abdelmoamen@gmail.com",
]);
exports.ADMIN_EMAIL_ALLOWLIST = new Set([
    "moamen.elsayed.abdelmoamen@gmail.com",
    "admin@elbatalexpress.com",
]);
/**
 * Unified, strict administrator authorization check aligned with firestore.rules and storage.rules.
 * Requires:
 *  - authenticated UID
 *  - verified Firebase Auth email token (`email_verified === true`)
 *  - either an active/approved `admins/{uid}` document with `emailVerified === true` and admin role
 *    OR a verified allowlisted super-admin email (never bypassing an explicitly suspended/blocked admin doc).
 */
function evaluateVerifiedAdminAccess(params) {
    var _a, _b, _c, _d;
    const uid = typeof ((_a = params.authContext) === null || _a === void 0 ? void 0 : _a.uid) === "string" ? params.authContext.uid.trim() : "";
    if (!uid) {
        throw new types_js_1.DomainHttpsError("unauthenticated", "يجب تسجيل الدخول بحساب مسؤول معتمد لتنفيذ هذا الإجراء.");
    }
    const token = (_c = (_b = params.authContext) === null || _b === void 0 ? void 0 : _b.token) !== null && _c !== void 0 ? _c : {};
    const tokenEmail = typeof token.email === "string" ? token.email.trim().toLowerCase() : "";
    const tokenEmailVerified = token.email_verified === true;
    if (!tokenEmailVerified) {
        throw new types_js_1.DomainHttpsError("permission-denied", "يجب تأكيد البريد الإلكتروني لحساب الإدارة قبل تنفيذ هذا الإجراء.");
    }
    const adminDocData = params.adminDocExists ? ((_d = params.adminDocData) !== null && _d !== void 0 ? _d : {}) : undefined;
    const docRole = readString(adminDocData, "role").toLowerCase();
    const docStatus = readString(adminDocData, "status").toLowerCase();
    if (adminDocData &&
        ["suspended", "disabled", "blocked", "banned", "rejected", "inactive"].includes(docStatus)) {
        throw new types_js_1.DomainHttpsError("permission-denied", "حساب الإدارة موقوف أو غير نشط حالياً ولا يملك صلاحية تنفيذ هذا الإجراء.");
    }
    const isActiveAdminDoc = Boolean(adminDocData) &&
        (docRole === "admin" || docRole === "super_admin") &&
        (adminDocData === null || adminDocData === void 0 ? void 0 : adminDocData.emailVerified) === true &&
        ["active", "approved"].includes(docStatus);
    const isVerifiedAllowlistedEmail = Boolean(tokenEmail) && exports.ADMIN_EMAIL_ALLOWLIST.has(tokenEmail);
    if (!isActiveAdminDoc && !isVerifiedAllowlistedEmail) {
        throw new types_js_1.DomainHttpsError("permission-denied", "هذا الحساب لا يمتلك صلاحية مدير نشطة ومعتمدة لتنفيذ عمليات الإدارة.");
    }
    const isMasterByEmail = Boolean(tokenEmail) && exports.MASTER_ADMIN_EMAILS.has(tokenEmail);
    const isMasterByDoc = isActiveAdminDoc &&
        ((adminDocData === null || adminDocData === void 0 ? void 0 : adminDocData.isMasterAdmin) === true ||
            (adminDocData === null || adminDocData === void 0 ? void 0 : adminDocData.isSuperAdmin) === true ||
            docRole === "super_admin");
    const name = readString(adminDocData, "displayName", "name") ||
        (typeof token.name === "string" && token.name.trim() ? token.name.trim() : "") ||
        tokenEmail ||
        "مسؤول النظام";
    return {
        uid,
        email: tokenEmail || readString(adminDocData, "email"),
        name,
        isMasterAdmin: Boolean(isMasterByEmail || isMasterByDoc),
    };
}
/**
 * Formats an epoch timestamp (ms) into YYYY-MM-DD (UTC).
 */
function formatYmdUtc(ms) {
    return new Date(ms).toISOString().split("T")[0];
}
/**
 * Parses a strict YYYY-MM-DD calendar date into UTC midnight (00:00:00.000Z).
 */
function parseYmdStartUtc(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
        return null;
    const ms = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
}
/**
 * Parses a strict YYYY-MM-DD calendar date into UTC end-of-day (23:59:59.999Z).
 */
function parseYmdEndUtc(value) {
    const start = parseYmdStartUtc(value);
    return start === null ? null : start + 86400000 - 1;
}
/**
 * Computes the single canonical inclusive subscription period window across all flows:
 * - Start: 00:00:00.000Z on `startDate`
 * - End:   23:59:59.999Z on `startDate + (durationDays - 1)` (exact durationDays * 24h)
 */
function computeUnifiedSubscriptionWindow(startInput, durationDays) {
    const safeDays = Math.max(1, Math.min(365, Math.round(durationDays || 30)));
    const startYmd = typeof startInput === "string" ? startInput.trim() : formatYmdUtc(startInput);
    const startDateMs = parseYmdStartUtc(startYmd);
    if (startDateMs === null) {
        throw new types_js_1.DomainHttpsError("invalid-argument", "تاريخ بداية الاشتراك غير صالح.");
    }
    const endDateMs = startDateMs + safeDays * 86400000 - 1;
    return {
        startDate: startYmd,
        endDate: formatYmdUtc(endDateMs),
        startDateMs,
        endDateMs,
    };
}
/**
 * Resolves the effective concurrent captain limit (1..100) for a merchant subscription,
 * supporting both custom packages (e.g. 5, 10, 12, 100) and legacy subscriptions (planId 1..4).
 */
function resolveEffectiveCaptainLimit(merchantData, subData) {
    var _a, _b, _c;
    const direct = (_a = readNumber(subData, "maxCaptains", "captainLimit", "captainsCount", "allowedCaptains")) !== null && _a !== void 0 ? _a : readNumber(merchantData, "maxCaptains", "captainLimit", "captainsCount", "allowedCaptains");
    if (direct !== null) {
        const rounded = Math.round(direct);
        if (rounded >= exports.MIN_PACKAGE_CAPTAINS && rounded <= exports.MAX_PACKAGE_CAPTAINS) {
            return rounded;
        }
        return 0;
    }
    const legacyNumericPlanId = (_c = (_b = readNumber(subData, "planId")) !== null && _b !== void 0 ? _b : readNumber(merchantData, "planId")) !== null && _c !== void 0 ? _c : 0;
    const legacyLimits = { 1: 2, 2: 4, 3: 6, 4: 8 };
    if (legacyLimits[legacyNumericPlanId]) {
        return legacyLimits[legacyNumericPlanId];
    }
    const planName = readString(subData, "planName", "packageName", "plan", "subscriptionPlan") ||
        readString(merchantData, "planName", "packageName", "plan", "subscriptionPlan");
    const numMatch = planName.match(/\b(\d{1,3})\b/);
    if (numMatch) {
        const parsed = Number(numMatch[1]);
        if (parsed >= exports.MIN_PACKAGE_CAPTAINS && parsed <= exports.MAX_PACKAGE_CAPTAINS) {
            return parsed;
        }
    }
    return 0;
}
/**
 * Resolves the canonical plan identifier preserving both string custom IDs (e.g. `plan_10_captains`)
 * and legacy numeric IDs (`1..4`) without collapsing custom string IDs to `0`.
 */
function resolveCanonicalPlanIdentifier(merchantData, subData) {
    const explicitKey = readString(subData, "planKey", "packageId") ||
        readString(merchantData, "planKey", "packageId");
    const rawSubPlanId = subData === null || subData === void 0 ? void 0 : subData.planId;
    const rawMerchantPlanId = merchantData === null || merchantData === void 0 ? void 0 : merchantData.planId;
    const rawPlanId = rawSubPlanId !== undefined && rawSubPlanId !== null && String(rawSubPlanId).trim() !== ""
        ? rawSubPlanId
        : rawMerchantPlanId;
    if (typeof rawPlanId === "string" && rawPlanId.trim()) {
        const clean = rawPlanId.trim();
        return {
            planId: /^\d+$/.test(clean) ? Number(clean) : clean,
            planKey: explicitKey || clean,
        };
    }
    if (typeof rawPlanId === "number" && Number.isFinite(rawPlanId) && rawPlanId > 0) {
        return {
            planId: rawPlanId,
            planKey: explicitKey || String(rawPlanId),
        };
    }
    if (explicitKey) {
        return { planId: explicitKey, planKey: explicitKey };
    }
    return { planId: 0, planKey: "" };
}
const DISALLOWED_CAPTAIN_STATUSES = new Set([
    "banned",
    "suspended",
    "disabled",
    "blocked",
    "pending",
    "inactive",
    "rejected",
]);
const DISALLOWED_ORDER_STATUSES = new Set([
    "cancelled",
    "canceled",
    "rejected",
    "declined",
    "expired",
    "delivered",
    "completed",
    "done",
]);
const AVAILABLE_ORDER_STATUSES = new Set([
    "pending",
    "searching",
    "offered",
    "new",
    "ready",
    "ready_for_pickup",
    "waiting_driver",
]);
exports.ACTIVE_ORDER_STATUSES = new Set([
    "accepted",
    "assigned",
    "arrived_at_merchant",
    "at_store",
    "arrived",
    "arrived_store",
    "picked_up",
    "order_data_entered",
    "data_entered",
    "awaiting_merchant_confirmation",
    "awaiting_confirmation",
    "merchant_rejected",
    "en_route",
    "out_for_delivery",
    "delivering",
    "on_the_way",
]);
/**
 * Reads the first non-empty string among candidate keys.
 * @param {Record<string, unknown> | undefined} data Document fields.
 * @param {string[]} keys Candidate field names.
 * @return {string} Trimmed string or empty string.
 */
function readString(data, ...keys) {
    if (!data)
        return "";
    for (const k of keys) {
        const val = data[k];
        if (typeof val === "string" && val.trim().length > 0) {
            return val.trim();
        }
        if (typeof val === "number" && Number.isFinite(val)) {
            return String(val);
        }
    }
    return "";
}
/**
 * Reads a finite number among candidate keys.
 * @param {Record<string, unknown> | undefined} data Document fields.
 * @param {string[]} keys Candidate field names.
 * @return {number | null} Finite number or null.
 */
function readNumber(data, ...keys) {
    if (!data)
        return null;
    for (const k of keys) {
        const raw = data[k];
        if (typeof raw === "number" && Number.isFinite(raw)) {
            return raw;
        }
        if (typeof raw === "string" && raw.trim().length > 0) {
            const parsed = Number(raw.trim());
            if (Number.isFinite(parsed))
                return parsed;
        }
    }
    return null;
}
/**
 * Parses a Firestore Timestamp, Date, ISO string, or epoch ms/s number into ms.
 * @param {unknown} raw Timestamp candidate value.
 * @return {number} Epoch milliseconds or 0 if invalid.
 */
function parseTimestampMs(raw) {
    var _a;
    if (raw === null || raw === undefined)
        return 0;
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
        return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
    }
    if (raw instanceof Date) {
        const ms = raw.getTime();
        return Number.isFinite(ms) ? ms : 0;
    }
    if (typeof raw === "string" && raw.trim().length > 0) {
        const num = Number(raw.trim());
        if (Number.isFinite(num) && num > 0) {
            return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
        }
        const parsed = Date.parse(raw.trim());
        return Number.isFinite(parsed) ? parsed : 0;
    }
    if (typeof raw === "object") {
        const obj = raw;
        if (typeof obj.toMillis === "function") {
            try {
                const ms = obj.toMillis();
                return Number.isFinite(ms) ? ms : 0;
            }
            catch (_b) {
                return 0;
            }
        }
        const secs = (_a = obj.seconds) !== null && _a !== void 0 ? _a : obj._seconds;
        if (typeof secs === "number" && Number.isFinite(secs)) {
            return Math.round(secs * 1000);
        }
    }
    return 0;
}
/**
 * Checks whether a value inside an assignment field is a placeholder/empty value.
 * @param {string} val Raw assignment field value.
 * @return {boolean} True if unassigned.
 */
function isPlaceholderOrUnassigned(val) {
    const s = val.trim().toLowerCase();
    return !s || s === "null" || s === "undefined" || s === "none" || s === "n/a";
}
/**
 * Validates that a Firestore document under captains/{uid} belongs to an eligible captain
 * while preserving legacy accounts where `accountType` was absent and `role == "captain"`.
 * @param {Record<string, unknown> | undefined} data Captain document data.
 * @return {boolean} True when eligible captain identity.
 */
function isEligibleCaptainIdentity(data) {
    if (!data)
        return false;
    const accountType = readString(data, "accountType").toLowerCase();
    const role = readString(data, "role").toLowerCase();
    if (accountType) {
        if (accountType !== "captain")
            return false;
        if (role && role !== "captain" && role !== "driver")
            return false;
        return true;
    }
    return role === "captain";
}
/**
 * Resolves the canonical moderation status of a captain document while preserving
 * backward compatibility for legacy approved captains lacking `accountStatus`/`isApproved`.
 * @param {Record<string, unknown> | undefined} data Captain document fields.
 * @return {CaptainAccountStatus} Normalized moderation status.
 */
function resolveCaptainAccountStatus(data) {
    if (!data)
        return "pending";
    const rawAccountStatus = readString(data, "accountStatus").toLowerCase();
    if (rawAccountStatus === "blocked" || rawAccountStatus === "banned") {
        return "blocked";
    }
    if (rawAccountStatus === "suspended" || rawAccountStatus === "disabled") {
        return "suspended";
    }
    if (rawAccountStatus === "rejected") {
        return "rejected";
    }
    if (rawAccountStatus === "pending" || rawAccountStatus === "pending_review") {
        return "pending";
    }
    if (rawAccountStatus === "approved" || rawAccountStatus === "active") {
        if (data.isBlocked === true)
            return "blocked";
        if (data.isSuspended === true)
            return "suspended";
        return "approved";
    }
    if (data.isBlocked === true)
        return "blocked";
    if (data.isSuspended === true)
        return "suspended";
    const rawStatus = readString(data, "status").toLowerCase();
    if (rawStatus === "blocked" || rawStatus === "banned") {
        return "blocked";
    }
    if (rawStatus === "suspended" || rawStatus === "disabled" || rawStatus === "inactive") {
        return "suspended";
    }
    if (rawStatus === "rejected") {
        return "rejected";
    }
    if (rawStatus === "pending" || rawStatus === "pending_review") {
        return "pending";
    }
    if (data.isApproved === false) {
        return "pending";
    }
    if (data.isApproved === true ||
        ["active", "online", "offline", "busy", "available", "approved"].includes(rawStatus)) {
        return "approved";
    }
    return "pending";
}
/**
 * Extracts latitude and longitude from flat or nested captain/merchant coordinate fields.
 * @param {Record<string, unknown> | undefined} data Document fields.
 * @return {{lat: number, lng: number} | null} Coordinates or null if missing/zero.
 */
function extractCoordinates(data) {
    if (!data)
        return null;
    let lat = readNumber(data, "latitude", "lat", "currentLat", "pickupLat", "storeLat", "merchantLat", "restaurantLat");
    let lng = readNumber(data, "longitude", "lng", "currentLng", "pickupLng", "storeLng", "merchantLng", "restaurantLng");
    if (lat === null || lng === null) {
        for (const nestedKey of ["location", "coordinates", "coords"]) {
            const nested = data[nestedKey];
            if (nested && typeof nested === "object") {
                const obj = nested;
                const nLat = readNumber(obj, "latitude", "_latitude", "lat");
                const nLng = readNumber(obj, "longitude", "_longitude", "lng");
                if (nLat !== null && nLng !== null) {
                    lat = nLat;
                    lng = nLng;
                    break;
                }
            }
        }
    }
    if (lat === null ||
        lng === null ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180 ||
        (lat === 0 && lng === 0)) {
        return null;
    }
    return { lat, lng };
}
/**
 * Computes Haversine distance in kilometers between two coordinates.
 * @param {number} lat1 Origin latitude.
 * @param {number} lng1 Origin longitude.
 * @param {number} lat2 Destination latitude.
 * @param {number} lng2 Destination longitude.
 * @return {number} Distance in kilometers.
 */
function haversineDistanceKm(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371.0;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) *
            Math.cos(toRad(lat2)) *
            Math.sin(dLng / 2) *
            Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}
/**
 * Validates captain account approval, online state, and fresh GPS coordinates.
 * @param {Record<string, unknown> | undefined} data Captain document data.
 * @param {number} nowMs Current epoch milliseconds.
 * @return {{lat: number, lng: number}} Verified captain coordinates.
 */
function assertCaptainOperationalForOrder(data, nowMs) {
    if (!data || !isEligibleCaptainIdentity(data)) {
        throw new types_js_1.DomainHttpsError("permission-denied", "هذا الحساب غير مسجل ككابتن في النظام.");
    }
    const accountStatus = resolveCaptainAccountStatus(data);
    if (accountStatus === "pending") {
        throw new types_js_1.DomainHttpsError("permission-denied", "حسابك قيد المراجعة ولم يتم اعتماده من الإدارة بعد.");
    }
    if (accountStatus === "rejected") {
        throw new types_js_1.DomainHttpsError("permission-denied", "تم رفض طلب تسجيل حسابك ولا يمكنك استقبال الطلبات.");
    }
    if (accountStatus === "suspended") {
        throw new types_js_1.DomainHttpsError("permission-denied", "تم إيقاف حسابك مؤقتاً من قبل الإدارة.");
    }
    if (accountStatus === "blocked") {
        throw new types_js_1.DomainHttpsError("permission-denied", "تم حظر هذا الحساب نهائياً من النظام.");
    }
    const status = readString(data, "status").toLowerCase();
    const isBlocked = data.isBlocked === true;
    const isSuspended = data.isSuspended === true;
    const canReceive = data.canReceiveOrders;
    const isReceiving = data.isReceivingOrders;
    const receiveOrders = data.receiveOrders;
    const receptionDisabled = data.orderReceptionDisabled === true;
    if (data.isApproved === false ||
        DISALLOWED_CAPTAIN_STATUSES.has(status) ||
        isBlocked ||
        isSuspended ||
        canReceive === false ||
        isReceiving === false ||
        receiveOrders === false ||
        receptionDisabled) {
        throw new types_js_1.DomainHttpsError("permission-denied", "حسابك غير مفعل أو موقوف حالياً، لا يمكنك قبول الطلبات.");
    }
    const workStatus = readString(data, "workStatus").toLowerCase();
    const readyShiftKey = readString(data, "readyShiftKey");
    const workingShiftKey = readString(data, "workingShiftKey");
    if (workStatus !== "working" || data.readyConfirmed !== true ||
        !readyShiftKey || readyShiftKey !== workingShiftKey) {
        throw new types_js_1.DomainHttpsError("failed-precondition", "يجب تأكيد الجاهزية والدخول في حالة يعمل الآن داخل الشفت قبل استقبال الطلبات.");
    }
    const presenceStatus = readString(data, "presenceStatus").toLowerCase();
    if (data.isOnline !== true || presenceStatus === "offline") {
        throw new types_js_1.DomainHttpsError("failed-precondition", "لا يمكنك قبول أو استلام طلبات وأنت في وضع غير متصل.");
    }
    const coords = extractCoordinates(data);
    if (!coords) {
        throw new types_js_1.DomainHttpsError("failed-precondition", "يرجى تفعيل الموقع (GPS) وإرسال إحداثيات صالحة قبل قبول الطلب.");
    }
    const lastLocMs = Math.max(parseTimestampMs(data.lastLocationTimestamp), parseTimestampMs(data.lastLocationUpdate));
    if (lastLocMs <= 0 || nowMs - lastLocMs > exports.MAX_LOCATION_AGE_MS) {
        throw new types_js_1.DomainHttpsError("failed-precondition", "انتهت صلاحية آخر تحديث لموقعك (GPS). يرجى تحديث موقعك وإعادة المحاولة.");
    }
    return coords;
}
/**
 * Evaluates whether a captain document satisfies all non-shift dispatch criteria.
 * @param {Record<string, unknown> | undefined} data Captain document data.
 * @param {number} nowMs Current epoch milliseconds.
 * @return {boolean} True when candidate is online, active, and has fresh GPS.
 */
function isCaptainCandidateBaseEligible(data, nowMs) {
    try {
        assertCaptainOperationalForOrder(data, nowMs);
        return true;
    }
    catch (_a) {
        return false;
    }
}
/**
 * Extracts normalized assignee UID from an order document.
 * @param {Record<string, unknown>} order Order document fields.
 * @return {string} Assigned captain UID or empty string.
 */
function extractOrderCaptainUid(order) {
    const raw = readString(order, "captainId", "captain_id", "driverId", "driver_id", "assignedCaptainId", "assignedDriverId", "captainUid", "driverUid");
    return isPlaceholderOrUnassigned(raw) ? "" : raw;
}
/**
 * Extracts array of unique string IDs from an array field.
 * @param {unknown} raw Field value.
 * @return {string[]} Unique trimmed non-empty strings.
 */
function readStringList(raw) {
    if (!Array.isArray(raw))
        return [];
    const seen = new Set();
    for (const item of raw) {
        const s = typeof item === "string" ? item.trim() : "";
        if (s.length > 0)
            seen.add(s);
    }
    return Array.from(seen);
}
/**
 * Normalizes order status string safely.
 * @param {Record<string, unknown>} order Order document fields.
 * @return {string} Lowercase normalized status string.
 */
function readNormalizedOrderStatus(order) {
    return readString(order, "status", "order_status", "orderStatus", "state")
        .toLowerCase();
}
/**
 * Returns true only for terminal order states that release merchant package capacity.
 * In particular, "out_for_delivery" and "delivering" are active states, not terminal.
 */
function isTerminalMerchantOrderStatus(status) {
    const value = status.trim().toLowerCase();
    return [
        "delivered", "completed", "complete", "done", "cancelled", "canceled",
        "expired", "failed", "declined", "rejected",
        "ملغي", "ملغى", "تم الإلغاء", "تم الالغاء", "تم التسليم", "تم التوصيل",
        "مكتمل", "مكتملة", "انتهى", "منتهي", "منتهية",
    ].includes(value);
}
/**
 * Resolves effective normalized status accounting for merchantConfirmed flag.
 * @param {Record<string, unknown>} order Order document fields.
 * @return {string} Canonical lowercase status key.
 */
function resolveEffectiveOrderStatus(order) {
    const raw = readNormalizedOrderStatus(order) || "pending";
    const confirmed = isTruthyFlag(order.merchantConfirmed);
    if (raw === "awaiting_merchant_confirmation" && confirmed) {
        return "en_route";
    }
    return raw;
}
/**
 * Checks whether a dynamic Firestore value represents boolean true.
 * @param {unknown} val Candidate value.
 * @return {boolean} True when truthy.
 */
function isTruthyFlag(val) {
    if (val === true)
        return true;
    if (typeof val === "number")
        return val === 1;
    if (typeof val === "string") {
        const s = val.trim().toLowerCase();
        return s === "true" || s === "1" || s === "yes";
    }
    return false;
}
/**
 * Checks whether an order status is still open for captain acceptance.
 * @param {string} status Normalized status string.
 * @return {boolean} True when status is open/pending.
 */
function isOrderStatusOpenForAccept(status) {
    return !DISALLOWED_ORDER_STATUSES.has(status) && AVAILABLE_ORDER_STATUSES.has(status);
}
/**
 * Checks whether an order status counts as an active ongoing trip blocking concurrent orders.
 * @param {string} status Normalized status string.
 * @return {boolean} True if active trip.
 */
function isOrderStatusBlockingActiveTrip(status) {
    return exports.ACTIVE_ORDER_STATUSES.has(status);
}
/**
 * Sanitizes and validates an incoming orderId parameter from callable payloads.
 * @param {unknown} raw Raw orderId payload value.
 * @return {string} Cleaned order document ID.
 */
function requireValidOrderId(raw) {
    if (typeof raw !== "string") {
        throw new types_js_1.DomainHttpsError("invalid-argument", "معرّف الطلب غير صالح.");
    }
    const clean = raw.trim().replace(/^#+/, "").trim();
    if (!clean || clean.length > 128 || clean.includes("/")) {
        throw new types_js_1.DomainHttpsError("invalid-argument", "معرّف الطلب غير صالح.");
    }
    return clean;
}
/**
 * Validates merchant account status and active non-expired subscription.
 * @param {string} merchantId Merchant document ID.
 * @param {Record<string, unknown> | undefined} merchantData Merchant document data.
 * @param {Record<string, unknown> | undefined} subData Subscription document data.
 * @param {number} nowMs Current epoch milliseconds.
 */
function assertMerchantAndSubscriptionValid(merchantId, merchantData, subData, nowMs) {
    var _a, _b;
    if (!merchantId)
        return;
    if (!subData) {
        throw new types_js_1.DomainHttpsError("failed-precondition", "لا يوجد سجل اشتراك موثوق لهذا التاجر؛ لا يمكن إنشاء طلب جديد.");
    }
    if (merchantData) {
        const mStatus = readString(merchantData, "status").toLowerCase();
        if (merchantData.isBlocked === true ||
            merchantData.isSuspended === true ||
            ["banned", "suspended", "disabled", "blocked", "inactive"].includes(mStatus)) {
            throw new types_js_1.DomainHttpsError("failed-precondition", "حساب التاجر موقوف حالياً ولا يمكن قبول هذا الطلب.");
        }
        // A canonical active subscriptions/{uid} record must not be invalidated by a
        // stale mirror flag on merchants/{uid}. The mirror wins only when it has a
        // strictly newer subscriptionVersion (e.g. a direct Admin dashboard update).
        const canonicalStatus = readString(subData, "status", "subscriptionStatus", "planStatus").toLowerCase();
        const canonicalVersion = Number((_a = subData === null || subData === void 0 ? void 0 : subData.subscriptionVersion) !== null && _a !== void 0 ? _a : 0);
        const merchantVersion = Number((_b = merchantData.subscriptionVersion) !== null && _b !== void 0 ? _b : 0);
        const canonicalActive = [
            "active", "approved", "trial", "نشط", "نشطة", "ساري", "سارية",
        ].includes(canonicalStatus);
        const canonicalSubscriptionWins = Boolean(subData) &&
            canonicalActive &&
            canonicalVersion >= merchantVersion;
        if (!canonicalSubscriptionWins) {
            const embeddedSubStatus = readString(merchantData, "subscriptionStatus", "planStatus").toLowerCase();
            if (merchantData.isSubscribed === false ||
                ["expired", "suspended", "cancelled", "canceled", "inactive"].includes(embeddedSubStatus)) {
                throw new types_js_1.DomainHttpsError("failed-precondition", "اشتراك التاجر منتهي أو غير نشط حالياً.");
            }
            const mSubEnd = Math.max(parseTimestampMs(merchantData.subscriptionEndDate), parseTimestampMs(merchantData.subscriptionExpiresAt));
            if (mSubEnd > 0 && nowMs > endOfDayMs(mSubEnd)) {
                throw new types_js_1.DomainHttpsError("failed-precondition", "انتهت صلاحية اشتراك التاجر ولا يمكن قبول الطلب.");
            }
        }
    }
    if (subData) {
        // The canonical subscription document is authoritative. Its existence alone
        // must never be interpreted as proof of an active paid plan.
        const sStatus = readString(subData, "status", "subscriptionStatus", "planStatus").toLowerCase();
        const merchantSubStatus = readString(merchantData, "subscriptionStatus", "planStatus").toLowerCase();
        const activeStatuses = [
            "active", "approved", "trial", "enabled", "valid", "subscribed",
            "نشط", "نشطة", "ساري", "سارية",
        ];
        const inactiveStatuses = [
            "expired", "suspended", "disabled", "blocked", "cancelled", "canceled",
            "inactive", "pending", "pending_review", "under_review",
            "resubmission_required", "resubmission_requested", "rejected", "unsubscribed",
        ];
        if (sStatus && inactiveStatuses.includes(sStatus)) {
            throw new types_js_1.DomainHttpsError("failed-precondition", "اشتراك التاجر منتهي أو موقوف أو لم تتم الموافقة عليه.");
        }
        if (sStatus && !activeStatuses.includes(sStatus)) {
            throw new types_js_1.DomainHttpsError("failed-precondition", "حالة اشتراك التاجر غير معروفة؛ يرجى مراجعة الإدارة.");
        }
        if (subData.isActive === false || subData.isSubscribed === false) {
            throw new types_js_1.DomainHttpsError("failed-precondition", "اشتراك التاجر غير نشط حالياً.");
        }
        const hasCanonicalActiveStatus = activeStatuses.includes(sStatus);
        const hasActiveFlag = subData.isActive === true ||
            subData.isSubscribed === true ||
            (!sStatus && activeStatuses.includes(merchantSubStatus) && (merchantData === null || merchantData === void 0 ? void 0 : merchantData.isSubscribed) === true);
        if (!hasCanonicalActiveStatus && !hasActiveFlag) {
            throw new types_js_1.DomainHttpsError("failed-precondition", "لا يوجد اشتراك نشط ومعتمد لهذا التاجر.");
        }
        const sPaymentStatus = readString(subData, "paymentStatus").toLowerCase();
        if (sPaymentStatus &&
            [
                "unpaid",
                "pending",
                "pending_verification",
                "rejected",
                "failed",
                "resubmission_required",
                "resubmission_requested",
                "pending_verification",
                "pending_review",
            ].includes(sPaymentStatus)) {
            throw new types_js_1.DomainHttpsError("failed-precondition", "لم يتم اعتماد الدفع لاشتراك التاجر بعد ولا يمكن طلب كباتن قبل الموافقة.");
        }
        const capLimit = readNumber(subData, "maxCaptains", "captainLimit", "captainsCount");
        if (capLimit !== null &&
            (capLimit < exports.MIN_PACKAGE_CAPTAINS || capLimit > exports.MAX_PACKAGE_CAPTAINS)) {
            throw new types_js_1.DomainHttpsError("failed-precondition", "الباقة الحالية لا تتضمن حداً صالحاً لعدد الكباتن.");
        }
        const startMs = Math.max(parseTimestampMs(subData.startDate), parseTimestampMs(subData.startDateMs), parseTimestampMs(subData.activatedAt), parseTimestampMs(subData.subscriptionStartDate));
        if (startMs > 0 && nowMs < startMs) {
            throw new types_js_1.DomainHttpsError("failed-precondition", "لم يبدأ اشتراك التاجر بعد؛ لا يمكن إنشاء طلب قبل تاريخ التفعيل.");
        }
        const endMs = Math.max(parseTimestampMs(subData.endDate), parseTimestampMs(subData.endDateMs), parseTimestampMs(subData.expiryDate), parseTimestampMs(subData.expiresAt), parseTimestampMs(subData.subscriptionEndDate));
        if (endMs > 0 && nowMs > endOfDayMs(endMs)) {
            throw new types_js_1.DomainHttpsError("failed-precondition", "انتهى اشتراك التاجر ولا يمكن إتمام هذا الطلب.");
        }
    }
}
function endOfDayMs(tsMs) {
    const d = new Date(tsMs);
    // If parsed from YYYY-MM-DD (00:00:00 UTC), allow until end of that day UTC+2
    if (d.getUTCHours() === 0 &&
        d.getUTCMinutes() === 0 &&
        d.getUTCSeconds() === 0) {
        return tsMs + 24 * 60 * 60 * 1000 - 1;
    }
    return tsMs;
}
//# sourceMappingURL=validators.js.map