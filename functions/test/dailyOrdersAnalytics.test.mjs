import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {
  aggregateDailyOrders,
  createMerchantAnalyticsRef,
  cairoDateKey,
  readOrderTimestamp,
} from "../lib/dailyOrdersAnalytics.js";

describe("Daily orders analytics aggregation", () => {
  it("uses the Africa/Cairo calendar date across UTC midnight", () => {
    assert.equal(cairoDateKey(Date.parse("2026-12-27T22:30:00.000Z")), "2026-12-28");
    assert.equal(cairoDateKey(Date.parse("2026-12-27T20:00:00.000Z")), "2026-12-27");
  });

  it("reads supported Firestore and JavaScript timestamp representations", () => {
    const expected = Date.parse("2026-12-28T10:00:00.000Z");
    assert.equal(readOrderTimestamp(expected), expected);
    assert.equal(readOrderTimestamp(new Date(expected)), expected);
    assert.equal(readOrderTimestamp("2026-12-28T10:00:00.000Z"), expected);
    assert.equal(readOrderTimestamp({toMillis: () => expected}), expected);
    assert.equal(readOrderTimestamp({toDate: () => new Date(expected)}), expected);
    assert.equal(readOrderTimestamp("not-a-date"), null);
  });

  it("aggregates counts by merchant and Cairo day with delivery average", () => {
    const rows = aggregateDailyOrders([
      {id: "a", data: {
        merchantId: "m1", status: "delivered",
        createdAt: "2026-12-27T22:30:00.000Z",
        deliveredAt: "2026-12-27T23:00:00.000Z",
      }},
      {id: "b", data: {
        merchantId: "m1", status: "cancelled",
        createdAt: "2026-12-27T22:45:00.000Z",
      }},
      {id: "c", data: {
        merchantId: "m1", status: "searching",
        createdAt: "2026-12-27T23:00:00.000Z",
      }},
      {id: "d", data: {
        merchantId: "m1", status: "delivered",
        createdAt: "2026-12-27T23:10:00.000Z",
        deliveredAt: "2026-12-27T23:50:00.000Z",
      }},
      {id: "e", data: {
        merchantId: "m2", status: "new_status",
        createdAt: "2026-12-27T22:30:00.000Z",
      }},
      {id: "f", data: {
        status: "delivered",
        createdAt: "2026-12-27T22:30:00.000Z",
      }},
      {id: "g", data: {
        merchantId: "m1", status: "delivered",
      }},
    ], "0123456789abcdef0123456789abcdef");

    assert.deepEqual(rows, [
      {
        merchant_ref: createMerchantAnalyticsRef("m2", "0123456789abcdef0123456789abcdef"),
        order_date: "2026-12-28",
        total_orders: 1,
        completed_orders: 0,
        cancelled_orders: 0,
        pending_orders: 1,
        average_delivery_minutes: null,
      },      {
        merchant_ref: createMerchantAnalyticsRef("m1", "0123456789abcdef0123456789abcdef"),
        order_date: "2026-12-28",
        total_orders: 4,
        completed_orders: 2,
        cancelled_orders: 1,
        pending_orders: 1,
        average_delivery_minutes: 35,
      },

    ]);
  });

  it("supports platform merchant ID aliases and terminal status aliases", () => {
    const createdAt = "2026-12-28T10:00:00.000Z";
    const rows = aggregateDailyOrders([
      {id: "a", data: {
        vendorId: "merchant-alias", state: "delivered",
        createdAt, deliveredAt: "2026-12-28T10:20:00.000Z",
      }},
      {id: "b", data: {
        ownerId: "merchant-alias", order_status: "تم التوصيل", createdAt,
      }},
      {id: "c", data: {
        restaurantId: "merchant-alias", orderStatus: "cancelled", createdAt,
      }},
      {id: "d", data: {
        storeId: "merchant-alias", status: "expired", createdAt,
      }},
      {id: "e", data: {
        merchantId: "merchant-alias", status: "declined", createdAt,
      }},
      {id: "f", data: {
        merchantId: "merchant-alias", status: "failed", createdAt,
      }},
      {id: "g", data: {
        merchantId: "merchant-alias", status: "تم الإلغاء", createdAt,
      }},
      {id: "h", data: {
        merchantId: "merchant-alias", status: "future_status", createdAt,
      }},
      {id: "i", data: {
        userId: "merchant-alias", status: "future_status", createdAt,
      }},
    ], "0123456789abcdef0123456789abcdef");

    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      merchant_ref: createMerchantAnalyticsRef(
        "merchant-alias",
        "0123456789abcdef0123456789abcdef"
      ),
      order_date: "2026-12-28",
      total_orders: 9,
      completed_orders: 2,
      cancelled_orders: 5,
      pending_orders: 2,
      average_delivery_minutes: 20,
    });
  });

  it("does not calculate a negative delivery duration", () => {
    const [row] = aggregateDailyOrders([{
      id: "bad-duration",
      data: {
        merchantId: "m1",
        status: "completed",
        createdAt: "2026-12-28T10:00:00.000Z",
        completedAt: "2026-12-28T09:00:00.000Z",
      },
    }], "0123456789abcdef0123456789abcdef");
    assert.equal(row.average_delivery_minutes, null);
    assert.equal(row.completed_orders, 1);
  });
});


describe("Merchant analytics pseudonymous references", () => {
  it("is deterministic and does not expose the original merchant identifier", () => {
    const secret = "0123456789abcdef0123456789abcdef";
    const first = createMerchantAnalyticsRef("merchant-private-123", secret);
    assert.equal(first, createMerchantAnalyticsRef("merchant-private-123", secret));
    assert.match(first, /^m_[a-f0-9]{64}$/);
    assert.equal(first.includes("merchant-private-123"), false);
  });

  it("separates merchants and rejects missing or weak inputs", () => {
    const secret = "0123456789abcdef0123456789abcdef";
    assert.notEqual(
      createMerchantAnalyticsRef("merchant-a", secret),
      createMerchantAnalyticsRef("merchant-b", secret)
    );
    assert.throws(() => createMerchantAnalyticsRef(" ", secret), /merchantId is required/);
    assert.throws(() => createMerchantAnalyticsRef("merchant-a", "short"), /at least 32/);
  });
});
