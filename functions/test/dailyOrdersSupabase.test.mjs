import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {upsertDailyOrderAggregates} from "../lib/dailyOrdersSupabase.js";

const config = {
  url: "https://lbfiewnoexxzlynpvsyj.supabase.co",
  serviceRoleKey: "server-only-test-key",
};

const sample = {
  merchant_ref: "m_0123456789abcdef",
  order_date: "2026-12-28",
  total_orders: 2,
  completed_orders: 1,
  cancelled_orders: 0,
  pending_orders: 1,
  average_delivery_minutes: 12.5,
};

describe("Supabase daily_orders REST upsert adapter", () => {
  it("does not call the API for an empty batch", async () => {
    let calls = 0;
    const count = await upsertDailyOrderAggregates([], config, async () => {
      calls += 1;
      return new Response(null, {status: 204});
    });
    assert.equal(count, 0);
    assert.equal(calls, 0);
  });

  it("uses HTTPS REST upsert and the unique conflict columns", async () => {
    let capturedUrl = "";
    let capturedInit;
    const count = await upsertDailyOrderAggregates([sample], config, async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(null, {status: 204});
    });
    assert.equal(count, 1);
    assert.match(capturedUrl, /\/rest\/v1\/daily_orders\?on_conflict=merchant_ref%2Corder_date/);
    assert.equal(capturedInit.method, "POST");
    assert.equal(capturedInit.headers.apikey, config.serviceRoleKey);
    assert.equal(capturedInit.headers.Authorization, `Bearer ${config.serviceRoleKey}`);
    assert.match(capturedInit.headers.Prefer, /resolution=merge-duplicates/);
    assert.deepEqual(JSON.parse(capturedInit.body), [sample]);
  });

  it("splits writes into batches of at most 500 rows", async () => {
    const requests = [];
    const rows = Array.from({length: 501}, (_, index) => ({
      ...sample,
      order_date: `2026-12-${String((index % 28) + 1).padStart(2, "0")}`,
    }));
    const count = await upsertDailyOrderAggregates(rows, config, async (_url, init) => {
      requests.push(JSON.parse(init.body).length);
      return new Response(null, {status: 204});
    });
    assert.equal(count, 501);
    assert.deepEqual(requests, [500, 1]);
  });

  it("rejects non-Supabase or non-HTTPS URLs and missing credentials", async () => {
    await assert.rejects(
      upsertDailyOrderAggregates([sample], {...config, url: "http://example.com"}),
      /HTTPS Supabase/
    );
    await assert.rejects(
      upsertDailyOrderAggregates([sample], {...config, serviceRoleKey: " "}),
      /server key is missing/
    );
  });

  it("does not expose response body or credentials in errors", async () => {
    await assert.rejects(
      upsertDailyOrderAggregates([sample], config, async () =>
        new Response("sensitive server response", {status: 500})
      ),
      (error) => {
        assert.equal(error.message, "Supabase daily_orders upsert failed with HTTP 500");
        assert.equal(error.message.includes(config.serviceRoleKey), false);
        return true;
      }
    );
  });
});
