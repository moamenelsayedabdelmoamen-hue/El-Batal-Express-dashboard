import {createHmac} from "node:crypto";

/**
 * Pure aggregation helpers for the daily_orders analytics table.
 *
 * This module deliberately performs no Firebase or Supabase I/O. It is safe to
 * unit-test and review before a scheduled sync or Firestore trigger is enabled.
 */
export interface DailyOrderAggregate {
  merchant_ref: string;
  order_date: string;
  total_orders: number;
  completed_orders: number;
  cancelled_orders: number;
  pending_orders: number;
  average_delivery_minutes: number | null;
}

type OrderRecord = Record<string, unknown>;

const COMPLETED_STATUSES = new Set([
  "delivered", "completed", "complete", "done",
  "تم_التسليم", "تم_التوصيل", "مكتمل", "مكتملة",
]);
const CANCELLED_STATUSES = new Set([
  "cancelled", "canceled", "rejected", "declined", "expired", "failed",
  "merchant_cancelled", "admin_cancelled",
  "ملغي", "ملغى", "مرفوض", "تم_الإلغاء", "تم_الالغاء",
]);
function readString(record: OrderRecord, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** Accepts Firestore Timestamp, Date, epoch milliseconds, or ISO date strings. */
export function readOrderTimestamp(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    // Firestore/application timestamps in this project are represented in ms.
    return value > 0 ? value : null;
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (value && typeof value === "object") {
    const candidate = value as {toMillis?: () => number; toDate?: () => Date};
    try {
      if (typeof candidate.toMillis === "function") {
        const ms = candidate.toMillis();
        return Number.isFinite(ms) && ms > 0 ? ms : null;
      }
      if (typeof candidate.toDate === "function") {
        const ms = candidate.toDate().getTime();
        return Number.isFinite(ms) && ms > 0 ? ms : null;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/** Derives a calendar date using the IANA timezone, not a fixed UTC offset. */
export function cairoDateKey(timestampMs: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestampMs));
  const values = new Map(parts.map((part) => [part.type, part.value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day) {
    throw new Error("Unable to derive Africa/Cairo calendar date");
  }
  return `${year}-${month}-${day}`;
}

function normalizedStatus(order: OrderRecord): string {
  return readString(order, "status", "order_status", "orderStatus", "state")
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Groups valid order documents by merchant and Cairo calendar day.
 * Documents without a merchant identifier or creation timestamp are skipped
 * rather than silently assigned to the wrong merchant/day.
 */
export function aggregateDailyOrders(
  orders: Array<{id: string; data: OrderRecord}>,
  hmacSecret: string
): DailyOrderAggregate[] {
  if (hmacSecret.length < 32) throw new Error("Analytics HMAC secret must contain at least 32 characters");
  const groups = new Map<string, DailyOrderAggregate & {deliveryMinutesTotal: number; deliverySamples: number}>();

  for (const document of orders) {
    const order = document.data;
    const merchantId = readString(
      order,
      "merchantId",
      "restaurantId",
      "storeId",
      "vendorId",
      "ownerId",
      "userId"
    );
    const createdAt = readOrderTimestamp(
      order.createdAt ?? order.created_at ?? order.orderCreatedAt ?? order.timestamp
    );
    if (!merchantId || createdAt === null) continue;

    const orderDate = cairoDateKey(createdAt);
    const key = `${merchantId}::${orderDate}`;
    let aggregate = groups.get(key);
    if (!aggregate) {
      aggregate = {
        merchant_ref: createMerchantAnalyticsRef(merchantId, hmacSecret),
        order_date: orderDate,
        total_orders: 0,
        completed_orders: 0,
        cancelled_orders: 0,
        pending_orders: 0,
        average_delivery_minutes: null,
        deliveryMinutesTotal: 0,
        deliverySamples: 0,
      };
      groups.set(key, aggregate);
    }

    aggregate.total_orders += 1;
    const status = normalizedStatus(order);
    if (COMPLETED_STATUSES.has(status)) {
      aggregate.completed_orders += 1;
      const deliveredAt = readOrderTimestamp(
        order.deliveredAt ?? order.completedAt ?? order.delivered_at ?? order.completed_at
      );
      if (deliveredAt !== null && deliveredAt >= createdAt) {
        aggregate.deliveryMinutesTotal += (deliveredAt - createdAt) / 60_000;
        aggregate.deliverySamples += 1;
      }
    } else if (CANCELLED_STATUSES.has(status)) {
      aggregate.cancelled_orders += 1;
    } else {
      // Known pending and unknown/new statuses remain visible as pending.
      aggregate.pending_orders += 1;
    }
  }

  return Array.from(groups.values())
    .map(({deliveryMinutesTotal, deliverySamples, ...aggregate}) => ({
      ...aggregate,
      average_delivery_minutes: deliverySamples > 0
        ? Math.round((deliveryMinutesTotal / deliverySamples) * 100) / 100
        : null,
    }))
    .sort((a, b) => a.order_date.localeCompare(b.order_date) || a.merchant_ref.localeCompare(b.merchant_ref));
}


/**
 * Produces a stable, non-reversible analytics identifier for a merchant.
 * The HMAC key must come from a server-only secret (never client config).
 */
export function createMerchantAnalyticsRef(merchantId: string, hmacSecret: string): string {
  const normalizedId = merchantId.trim();
  if (!normalizedId) throw new Error("merchantId is required");
  if (hmacSecret.length < 32) {
    throw new Error("Analytics HMAC secret must contain at least 32 characters");
  }
  return `m_${createHmac("sha256", hmacSecret).update(normalizedId, "utf8").digest("hex")}`;
}
