import test from "node:test";
import assert from "node:assert/strict";
import {buildMerchantReport} from "../lib/merchantReports.js";

test("merchant report counts merchant states and matches orders by canonical merchant id", () => {
  const result = buildMerchantReport("2026-12-30", [
    {id: "m1", data: {name: "متجر ألف", accountType: "merchant", isActive: true}},
    {id: "m2", data: {name: "متجر باء", status: "inactive"}},
    {id: "m3", data: {name: "متجر جيم", status: "pending"}},
  ], {
    orders: [
      {id: "o1", data: {merchantId: "m1", status: "delivered"}},
      {id: "o2", data: {restaurantId: "m1", status: "cancelled"}},
      {id: "o3", data: {storeId: "m2", status: "new"}},
      {id: "o4", data: {merchantId: "unknown", status: "delivered"}},
    ],
    uniqueOrderCount: 4,
    firestoreDocumentsRead: 4,
  });

  assert.equal(result.mode, "read_only");
  assert.equal(result.merchantsTotal, 3);
  assert.equal(result.merchantsActive, 1);
  assert.equal(result.merchantsInactive, 1);
  assert.equal(result.merchantsPending, 1);
  assert.equal(result.ordersTotal, 4);
  assert.equal(result.ordersMatchedToMerchant, 3);
  assert.equal(result.ordersWithoutKnownMerchant, 1);
  assert.deepEqual(result.merchants[0], {
    id: "m1",
    name: "متجر ألف",
    status: "active",
    totalOrders: 2,
    completedOrders: 1,
    cancelledOrders: 1,
    pendingOrders: 0,
  });
});

test("merchant report normalizes multi-word statuses (e.g. 'merchant cancelled' is not pending)", () => {
  const result = buildMerchantReport("2026-12-30", [
    {id: "m1", data: {name: "متجر ألف", isActive: true}},
  ], {
    orders: [
      {id: "o1", data: {merchantId: "m1", status: "merchant cancelled"}},
      {id: "o2", data: {merchantId: "m1", status: "new  order"}},
      {id: "o3", data: {merchantId: "m1", status: "Delivered"}},
    ],
    uniqueOrderCount: 3,
    firestoreDocumentsRead: 3,
  });

  assert.equal(result.merchants[0].totalOrders, 3);
  assert.equal(result.merchants[0].cancelledOrders, 1);
  assert.equal(result.merchants[0].completedOrders, 1);
  assert.equal(result.merchants[0].pendingOrders, 1);
  assert.equal(result.ordersMatchedToMerchant, 3);
  assert.equal(result.ordersWithoutKnownMerchant, 0);
});

test("merchant report deduplicates merchant documents and does not attribute orphan orders", () => {
  const result = buildMerchantReport("2026-12-30", [
    {id: "m1", data: {name: "Merchant One"}},
    {id: "m1", data: {name: "Duplicate"}},
  ], {
    orders: [{id: "o1", data: {merchantId: "missing", status: "delivered"}}],
    uniqueOrderCount: 1,
    firestoreDocumentsRead: 1,
  });

  assert.equal(result.merchantsTotal, 1);
  assert.equal(result.merchants[0].name, "Merchant One");
  assert.equal(result.ordersMatchedToMerchant, 0);
  assert.equal(result.ordersWithoutKnownMerchant, 1);
});
