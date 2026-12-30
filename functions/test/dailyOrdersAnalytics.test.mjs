import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Timestamp} from "firebase-admin/firestore";
import {
  aggregateDailyOrders,
  cairoDateKey,
  createMerchantAnalyticsRef,
  readOrderTimestamp,
} from "../lib/dailyOrdersAnalytics.js";
import {
  createDailyOrdersDryRunSummary,
  getCairoDateBounds,
  getPreviousCairoDateKey,
  readOrdersForCairoDate,
} from "../lib/dailyOrdersSync.js";

const HMAC_SECRET = "analytics-test-secret-2026-12-30";

test("Cairo date key changes at Cairo midnight, not UTC midnight", () => {
  assert.equal(cairoDateKey(Date.parse("2026-12-29T21:59:59.000Z")), "2026-12-29");
  assert.equal(cairoDateKey(Date.parse("2026-12-29T22:00:00.000Z")), "2026-12-30");
});

test("order timestamp reader accepts supported forms and rejects invalid values", () => {
  const date = new Date("2026-12-30T10:00:00.000Z");
  const expected = date.getTime();

  assert.equal(readOrderTimestamp(date), expected);
  assert.equal(readOrderTimestamp(expected), expected);
  assert.equal(readOrderTimestamp(date.toISOString()), expected);
  assert.equal(readOrderTimestamp({toMillis: () => expected}), expected);
  assert.equal(readOrderTimestamp({toDate: () => date}), expected);
  assert.equal(readOrderTimestamp("not-a-date"), null);
  assert.equal(readOrderTimestamp(new Date("invalid")), null);
  assert.equal(readOrderTimestamp({toMillis: () => { throw new Error("bad timestamp"); }}), null);
  assert.equal(readOrderTimestamp(null), null);
});

test("merchant analytics references are deterministic, opaque, and require a strong secret", () => {
  const first = createMerchantAnalyticsRef("merchant-123", HMAC_SECRET);
  assert.equal(first, createMerchantAnalyticsRef("merchant-123", HMAC_SECRET));
  assert.notEqual(first, createMerchantAnalyticsRef("merchant-123", HMAC_SECRET + "-rotated"));
  assert.match(first, /^m_[a-f0-9]{64}$/);
  assert.equal(first.includes("merchant-123"), false);
  assert.throws(() => createMerchantAnalyticsRef("", HMAC_SECRET), /merchantId is required/);
  assert.throws(() => createMerchantAnalyticsRef("merchant-123", "short"), /32 characters/);
});

test("daily aggregation groups merchants by Cairo date and classifies statuses", () => {
  const orders = [
    {
      id: "delivered-1",
      data: {
        merchantId: "merchant-a",
        createdAt: "2026-12-29T22:30:00.000Z",
        status: "delivered",
        deliveredAt: "2026-12-29T23:00:00.000Z",
      },
    },
    {
      id: "cancelled-1",
      data: {
        restaurantId: "merchant-a",
        createdAt: new Date("2026-12-30T00:30:00.000Z"),
        status: "cancelled",
      },
    },
    {
      id: "pending-1",
      data: {
        storeId: "merchant-b",
        createdAt: Date.parse("2026-12-30T02:00:00.000Z"),
        status: "new",
      },
    },
    {id: "missing-merchant", data: {createdAt: "2026-12-30T03:00:00.000Z", status: "pending"}},
    {id: "missing-date", data: {merchantId: "merchant-c", createdAt: "invalid", status: "pending"}},
  ];

  const rows = aggregateDailyOrders(orders, HMAC_SECRET);
  assert.equal(rows.length, 2);

  const merchantA = rows.find((row) => row.merchant_ref === createMerchantAnalyticsRef("merchant-a", HMAC_SECRET));
  const merchantB = rows.find((row) => row.merchant_ref === createMerchantAnalyticsRef("merchant-b", HMAC_SECRET));

  assert.ok(merchantA);
  assert.equal(merchantA.order_date, "2026-12-30");
  assert.equal(merchantA.total_orders, 2);
  assert.equal(merchantA.completed_orders, 1);
  assert.equal(merchantA.cancelled_orders, 1);
  assert.equal(merchantA.pending_orders, 0);
  assert.equal(merchantA.average_delivery_minutes, 30);

  assert.ok(merchantB);
  assert.equal(merchantB.total_orders, 1);
  assert.equal(merchantB.pending_orders, 1);
  assert.equal(merchantB.average_delivery_minutes, null);
});

test("dry-run summary returns totals only and always reports zero Supabase writes", () => {
  const summary = createDailyOrdersDryRunSummary("2026-12-30", {
    orders: [
      {id: "1", data: {merchantId: "merchant-a", createdAt: "2026-12-29T22:30:00.000Z", status: "delivered"}},
      {id: "2", data: {merchantId: "merchant-a", createdAt: "2026-12-29T23:30:00.000Z", status: "pending"}},
      {id: "3", data: {createdAt: "2026-12-29T23:40:00.000Z", status: "pending"}},
    ],
    uniqueOrderCount: 3,
    firestoreDocumentsRead: 3,
  }, HMAC_SECRET);

  assert.deepEqual(summary, {
    mode: "dry_run",
    date: "2026-12-30",
    timezone: "Africa/Cairo",
    firestoreDocumentsRead: 3,
    uniqueOrdersRead: 3,
    merchantDayRows: 1,
    ordersIncluded: 2,
    ordersSkipped: 1,
    supabaseWrites: 0,
  });

  assert.throws(() => createDailyOrdersDryRunSummary("2026-12-30", {
    orders: [],
    uniqueOrderCount: 1,
    firestoreDocumentsRead: 1,
  }, HMAC_SECRET), /inconsistent order count/);
  assert.throws(() => createDailyOrdersDryRunSummary("2026-12-30", {
    orders: [],
    uniqueOrderCount: 0,
    firestoreDocumentsRead: 0,
  }, "short"), /32 characters/);
});

test("Cairo date bounds span local midnight to the next local midnight", () => {
  const {startMs, endMs} = getCairoDateBounds("2026-12-30");
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  assert.equal(formatter.format(new Date(startMs)), "30/12/2026, 00:00:00");
  assert.equal(formatter.format(new Date(endMs)), "31/12/2026, 00:00:00");
  assert.ok(endMs > startMs);
  assert.throws(() => getCairoDateBounds("2026-02-30"), /valid calendar date/);
  assert.throws(() => getCairoDateBounds("30-12-2026"), /YYYY-MM-DD/);
});

test("previous Cairo date is calculated using the requested timezone", () => {
  const justAfterCairoMidnight = Date.parse("2026-12-29T22:30:00.000Z");
  assert.equal(getPreviousCairoDateKey(justAfterCairoMidnight), "2026-12-29");
});

test("Firestore reader paginates, applies Cairo bounds, and returns only matching orders", async () => {
  const {startMs, endMs} = getCairoDateBounds("2026-12-30");
  const records = [];

  for (let index = 0; index < 401; index += 1) {
    records.push({
      id: `in-${String(index).padStart(3, "0")}`,
      data: {
        merchantId: "merchant-a",
        createdAt: Timestamp.fromMillis(startMs + index * 1000),
      },
    });
  }
  records.push({
    id: "before-day",
    data: {merchantId: "merchant-a", createdAt: Timestamp.fromMillis(startMs - 1)},
  });
  records.push({
    id: "at-next-day",
    data: {merchantId: "merchant-a", createdAt: Timestamp.fromMillis(endMs)},
  });

  class FakeQuery {
    constructor(rows, filters = [], pageSize = Infinity, cursor = null) {
      this.rows = rows;
      this.filters = filters;
      this.pageSize = pageSize;
      this.cursor = cursor;
    }
    where(field, operator, value) {
      return new FakeQuery(this.rows, [...this.filters, {field, operator, value}], this.pageSize, this.cursor);
    }
    orderBy() {
      return this;
    }
    limit(value) {
      return new FakeQuery(this.rows, this.filters, value, this.cursor);
    }
    startAfter(snapshot) {
      return new FakeQuery(this.rows, this.filters, this.pageSize, snapshot);
    }
    async get() {
      let matches = this.rows.filter(({data}) => this.filters.every(({field, operator, value}) => {
        const current = data[field]?.toMillis?.();
        const boundary = value.toMillis();
        return operator === ">=" ? current >= boundary : current < boundary;
      }));
      matches.sort((left, right) => {
        const timeDiff = left.data.createdAt.toMillis() - right.data.createdAt.toMillis();
        return timeDiff || left.id.localeCompare(right.id);
      });
      if (this.cursor) {
        const cursorTime = this.cursor.data().createdAt.toMillis();
        matches = matches.filter(({id, data}) => {
          const time = data.createdAt.toMillis();
          return time > cursorTime || (time === cursorTime && id > this.cursor.id);
        });
      }
      const page = matches.slice(0, this.pageSize).map(({id, data}) => ({
        id,
        data: () => data,
      }));
      return {empty: page.length === 0, size: page.length, docs: page};
    }
  }

  const db = {
    collection: (name) => {
      assert.equal(name, "orders");
      return new FakeQuery(records);
    },
  };

  const result = await readOrdersForCairoDate(db, "2026-12-30");
  assert.equal(result.uniqueOrderCount, 401);
  assert.equal(result.firestoreDocumentsRead, 401);
  assert.equal(result.orders.length, 401);
  assert.equal(result.orders[0].id, "in-000");
  assert.equal(result.orders.at(-1).id, "in-400");
});

test("analytics callable verifies admin before Firestore reads and has no Supabase write path", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("export const previewDailyOrdersAnalytics = onCall(");
  const end = source.indexOf('const alibabaQwenApiKey = defineSecret("ALIBABA_QWEN_API_KEY");', start);
  assert.ok(start >= 0 && end > start, "daily analytics callable should exist");
  const callable = source.slice(start, end);
  const authIndex = callable.indexOf("await requireAdminUid(");
  const readIndex = callable.indexOf("readOrdersForCairoDate(getFirestore(), dateKey)");
  assert.ok(authIndex >= 0 && readIndex > authIndex, "verified admin authorization must precede Firestore reads");
  assert.match(callable, /secrets: \[analyticsHmacSecret\]/);
  assert.match(callable, /supabaseWrites: 0/);
  assert.doesNotMatch(callable, /upsertDailyOrderAggregates|fetch\(/);
});
