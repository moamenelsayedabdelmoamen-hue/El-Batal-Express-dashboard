import test from "node:test";
import assert from "node:assert/strict";
import {
  detectAiOperationalScope,
  normalizeAiOrderStatus,
  summarizeRecentOrders,
} from "../lib/aiOperationalContext.js";

test("AI data scope reads only the operational datasets relevant to the question", () => {
  assert.deepEqual(detectAiOperationalScope("كم عدد الطلبات النشطة؟"), {
    orders: true,
    captains: false,
  });
  assert.deepEqual(detectAiOperationalScope("كم كابتن متصل ويعمل الآن؟"), {
    orders: false,
    captains: true,
  });
  assert.deepEqual(detectAiOperationalScope("اعرض ملخص التشغيل والأداء"), {
    orders: true,
    captains: true,
  });
  assert.deepEqual(detectAiOperationalScope("ما أفضل طريقة لكتابة رسالة اعتذار؟"), {
    orders: false,
    captains: false,
  });
});

test("AI order status normalization recognizes persisted aliases without inventing a default", () => {
  assert.equal(normalizeAiOrderStatus("pending"), "new");
  assert.equal(normalizeAiOrderStatus("assigned"), "accepted");
  assert.equal(normalizeAiOrderStatus("ready_for_pickup"), "ready");
  assert.equal(normalizeAiOrderStatus("awaiting_merchant_confirmation"), "in_delivery");
  assert.equal(normalizeAiOrderStatus("completed"), "delivered");
  assert.equal(normalizeAiOrderStatus("declined"), "cancelled");
  assert.equal(normalizeAiOrderStatus("unmapped_status"), "unknown");
});

test("recent order summary labels its sample and excludes personally identifying fields", () => {
  const records = [
    {data: () => ({status: "pending", customerName: "PRIVATE_NAME", customerPhone: "01000000000"})},
    {data: () => ({status: "accepted", deliveryAddress: "PRIVATE_ADDRESS"})},
    {data: () => ({status: "delivered"})},
    {data: () => ({status: "unexpected_new_status"})},
  ];
  const summary = summarizeRecentOrders(records, 240);
  assert.match(summary, /إجمالي مستندات مجموعة orders: 240/);
  assert.match(summary, /حجم العينة المفحوصة: 4/);
  assert.match(summary, /التوزيع التالي يخص العينة فقط/);
  assert.match(summary, /جديدة \/ بانتظار كابتن: 1/);
  assert.match(summary, /مقبولة \/ تم تعيين كابتن: 1/);
  assert.match(summary, /تم توصيلها: 1/);
  assert.match(summary, /غير محددة أو غير معروفة: 1/);
  assert.equal(summary.includes("PRIVATE_NAME"), false);
  assert.equal(summary.includes("01000000000"), false);
  assert.equal(summary.includes("PRIVATE_ADDRESS"), false);
});

import {readFileSync} from "node:fs";

test("AI operational Firestore access remains behind verified-admin authorization", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("export const askBatalAI = onCall(");
  const end = source.indexOf("export const sendCaptainPushNotification", start);
  assert.ok(start >= 0 && end > start, "AI callable block should exist");
  const callable = source.slice(start, end);
  const authIndex = callable.indexOf("await requireAdminUid(");
  const readIndex = callable.indexOf("getBatalAiOperationalContext(getFirestore(), message)");
  assert.ok(authIndex >= 0 && readIndex > authIndex, "verified admin check must run before Firestore reads");
  assert.match(callable, /\{message, context: operationalContext\}/);
  assert.doesNotMatch(callable, /payload\.context/, "client-supplied context must not be trusted");
});
