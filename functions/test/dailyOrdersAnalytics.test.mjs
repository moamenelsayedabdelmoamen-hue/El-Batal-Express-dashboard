import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {
  aggregateDailyOrders,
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
