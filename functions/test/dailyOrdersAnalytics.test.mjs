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
    ]);

    assert.deepEqual(rows, [
      {
        merchantId: "m1",
        orderDate: "2026-12-28",
        totalOrders: 4,
        completedOrders: 2,
        cancelledOrders: 1,
        pendingOrders: 1,
        averageDeliveryMinutes: 35,
      },
      {
        merchantId: "m2",
        orderDate: "2026-12-28",
        totalOrders: 1,
        completedOrders: 0,
        cancelledOrders: 0,
        pendingOrders: 1,
        averageDeliveryMinutes: null,
      },
    ]);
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
    }]);
    assert.equal(row.averageDeliveryMinutes, null);
    assert.equal(row.completedOrders, 1);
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
