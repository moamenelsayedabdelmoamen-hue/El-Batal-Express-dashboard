import {Timestamp} from "firebase-admin/firestore";
import type {
  DocumentData,
  Firestore,
  Query,
  QueryDocumentSnapshot,
} from "firebase-admin/firestore";
import {aggregateDailyOrders, cairoDateKey} from "./dailyOrdersAnalytics.js";

const CAIRO_TIME_ZONE = "Africa/Cairo";
const PAGE_SIZE = 400;
const MAX_UNIQUE_ORDERS = 20_000;
const MAX_FIRESTORE_DOCUMENT_READS = 40_000;
const ORDER_TIMESTAMP_FIELDS = ["createdAt"] as const;

export interface DailyOrdersReadResult {
  orders: Array<{id: string; data: Record<string, unknown>}>;
  uniqueOrderCount: number;
  firestoreDocumentsRead: number;
}

export interface DailyOrdersDryRunSummary {
  mode: "dry_run";
  date: string;
  timezone: "Africa/Cairo";
  firestoreDocumentsRead: number;
  uniqueOrdersRead: number;
  merchantDayRows: number;
  ordersIncluded: number;
  ordersSkipped: number;
  supabaseWrites: 0;
}

/**
 * Creates a privacy-safe preview. Merchant identifiers and aggregate rows
 * remain server-side; only operational totals are returned to the caller.
 */
export function createDailyOrdersDryRunSummary(
  dateKey: string,
  readResult: DailyOrdersReadResult,
  hmacSecret: string
): DailyOrdersDryRunSummary {
  if (readResult.uniqueOrderCount !== readResult.orders.length) {
    throw new Error("Daily analytics reader returned an inconsistent order count");
  }

  const aggregates = aggregateDailyOrders(readResult.orders, hmacSecret);
  const ordersIncluded = aggregates.reduce(
    (total, row) => total + row.total_orders,
    0
  );

  if (ordersIncluded > readResult.uniqueOrderCount) {
    throw new Error("Daily analytics aggregate exceeds the number of source orders");
  }

  return {
    mode: "dry_run",
    date: dateKey,
    timezone: "Africa/Cairo",
    firestoreDocumentsRead: readResult.firestoreDocumentsRead,
    uniqueOrdersRead: readResult.uniqueOrderCount,
    merchantDayRows: aggregates.length,
    ordersIncluded,
    ordersSkipped: readResult.uniqueOrderCount - ordersIncluded,
    supabaseWrites: 0,
  };
}

/** Validates and shifts a YYYY-MM-DD calendar key without using local machine time. */
function shiftDateKey(dateKey: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) throw new Error("Date must use YYYY-MM-DD format");

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error("Date is not a valid calendar date");
  }

  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Converts Cairo local midnight to an exact UTC instant using the IANA timezone.
 * The iterative conversion accounts for Cairo UTC offset changes without a fixed offset.
 */
export function cairoLocalMidnightMs(dateKey: string): number {
  const nextDateKey = shiftDateKey(dateKey, 0);
  const [year, month, day] = nextDateKey.split("-").map(Number);

  const targetWallClock = new Date(0);
  targetWallClock.setUTCFullYear(year, month - 1, day);
  targetWallClock.setUTCHours(0, 0, 0, 0);
  const targetWallMs = targetWallClock.getTime();

  let candidateMs = targetWallMs;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: CAIRO_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const parts = new Map(
      formatter.formatToParts(new Date(candidateMs)).map((part) => [
        part.type,
        part.value,
      ])
    );

    const values = [
      parts.get("year"),
      parts.get("month"),
      parts.get("day"),
      parts.get("hour"),
      parts.get("minute"),
      parts.get("second"),
    ];

    if (values.some((value) => value === undefined)) {
      throw new Error("Unable to resolve Africa/Cairo midnight");
    }

    const [localYear, localMonth, localDay, hour, minute, second] =
      values.map(Number);

    const observedWallClock = new Date(0);
    observedWallClock.setUTCFullYear(localYear, localMonth - 1, localDay);
    observedWallClock.setUTCHours(hour, minute, second, 0);

    const adjustment = targetWallMs - observedWallClock.getTime();
    candidateMs += adjustment;

    if (adjustment === 0) return candidateMs;
  }

  throw new Error("Could not resolve Cairo local midnight safely");
}

export function getCairoDateBounds(dateKey: string): {
  startMs: number;
  endMs: number;
} {
  const startMs = cairoLocalMidnightMs(dateKey);
  const endMs = cairoLocalMidnightMs(shiftDateKey(dateKey, 1));

  if (endMs <= startMs) {
    throw new Error("Invalid Africa/Cairo date interval");
  }

  return {startMs, endMs};
}

/** Returns the previous calendar day according to Africa/Cairo. */
export function getPreviousCairoDateKey(nowMs = Date.now()): string {
  return shiftDateKey(cairoDateKey(nowMs), -1);
}

/**
 * Reads orders whose canonical server-createdAt timestamps fall within the
 * requested Cairo day. Results are paginated and bounded before aggregation.
 *
 * The limits are intentional: an unusually large day fails closed rather than
 * silently writing a partial daily report.
 */
export async function readOrdersForCairoDate(
  db: Firestore,
  dateKey: string
): Promise<DailyOrdersReadResult> {
  const {startMs, endMs} = getCairoDateBounds(dateKey);
  const start = Timestamp.fromMillis(startMs);
  const end = Timestamp.fromMillis(endMs);

  const uniqueOrders = new Map<
    string,
    {id: string; data: Record<string, unknown>}
  >();
  let firestoreDocumentsRead = 0;

  for (const field of ORDER_TIMESTAMP_FIELDS) {
    let cursor: QueryDocumentSnapshot<DocumentData> | undefined;

    let shouldContinue = true;
    while (shouldContinue) {
      let query: Query<DocumentData> = db.collection("orders")
        .where(field, ">=", start)
        .where(field, "<", end)
        .orderBy(field)
        .limit(PAGE_SIZE);

      if (cursor) query = query.startAfter(cursor);

      const page = await query.get();
      if (page.empty) {
        shouldContinue = false;
        continue;
      }

      firestoreDocumentsRead += page.size;
      if (firestoreDocumentsRead > MAX_FIRESTORE_DOCUMENT_READS) {
        throw new Error("Daily analytics read limit exceeded; no partial result returned");
      }

      for (const document of page.docs) {
        uniqueOrders.set(document.id, {
          id: document.id,
          data: document.data(),
        });
      }

      if (uniqueOrders.size > MAX_UNIQUE_ORDERS) {
        throw new Error("Daily analytics order limit exceeded; no partial result returned");
      }

      cursor = page.docs[page.docs.length - 1];
      shouldContinue = page.size === PAGE_SIZE;
    }
  }

  return {
    orders: Array.from(uniqueOrders.values()),
    uniqueOrderCount: uniqueOrders.size,
    firestoreDocumentsRead,
  };
}
