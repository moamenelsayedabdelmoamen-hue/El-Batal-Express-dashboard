import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {
  cairoLocalMidnightMs,
  createDailyOrdersDryRunSummary,
  getCairoDateBounds,
  getPreviousCairoDateKey,
} from "../lib/dailyOrdersSync.js";

describe("Daily orders sync Cairo date boundaries", () => {
  it("uses UTC+2 for a winter Cairo date", () => {
    const bounds = getCairoDateBounds("2026-12-28");
    assert.equal(bounds.startMs, Date.parse("2026-12-27T22:00:00.000Z"));
    assert.equal(bounds.endMs, Date.parse("2026-12-28T22:00:00.000Z"));
  });

  it("uses UTC+3 for a summer Cairo date", () => {
    const bounds = getCairoDateBounds("2026-07-15");
    assert.equal(bounds.startMs, Date.parse("2026-07-14T21:00:00.000Z"));
    assert.equal(bounds.endMs, Date.parse("2026-07-15T21:00:00.000Z"));
  });

  it("resolves the previous date using Cairo rather than UTC", () => {
    const now = Date.parse("2026-12-29T22:30:00.000Z");
    assert.equal(getPreviousCairoDateKey(now), "2026-12-29");
  });

  it("rejects malformed and impossible date keys", () => {
    assert.throws(() => cairoLocalMidnightMs("28-12-2026"), /YYYY-MM-DD/);
    assert.throws(() => cairoLocalMidnightMs("2026-02-30"), /valid calendar date/);
  });

  it("returns privacy-safe dry-run totals without writing to Supabase", () => {
    const summary = createDailyOrdersDryRunSummary(
      "2026-12-28",
      {
        firestoreDocumentsRead: 3,
        uniqueOrderCount: 3,
        orders: [
          {
            id: "order-1",
            data: {
              merchantId: "private-merchant-id",
              createdAt: new Date("2026-12-28T12:00:00.000Z"),
              status: "delivered",
            },
          },
          {
            id: "order-2",
            data: {
              merchantId: "private-merchant-id",
              createdAt: new Date("2026-12-28T13:00:00.000Z"),
              status: "pending",
            },
          },
          {
            id: "order-3",
            data: {
              createdAt: new Date("2026-12-28T14:00:00.000Z"),
              status: "pending",
            },
          },
        ],
      },
      "0123456789abcdef0123456789abcdef"
    );

    assert.deepEqual(summary, {
      mode: "dry_run",
      date: "2026-12-28",
      timezone: "Africa/Cairo",
      firestoreDocumentsRead: 3,
      uniqueOrdersRead: 3,
      merchantDayRows: 1,
      ordersIncluded: 2,
      ordersSkipped: 1,
      supabaseWrites: 0,
    });

    assert.equal(JSON.stringify(summary).includes("private-merchant-id"), false);
  });

});
