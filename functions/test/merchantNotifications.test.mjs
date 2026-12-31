import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const start = source.indexOf("export const sendMerchantPushNotification = onCall(");
const end = source.indexOf("\nfunction requireOrderId", start);
assert.ok(start >= 0 && end > start, "merchant notification callable should be exported");
const callable = source.slice(start, end);

test("merchant push callable is exported and admin protected", () => {
  assert.match(callable, /await requireAdminUid\(/);
  assert.match(callable, /\["all", "single"\]/);
});

test("merchant notifications are stored in each merchant inbox", () => {
  assert.match(callable, /merchantDoc\.ref\.collection\("notifications"\)/);
  assert.match(callable, /isRead: false/);
  assert.match(callable, /readAt: null/);
  assert.match(callable, /merchant_notification_logs/);
});

test("merchant notification images are restricted to the dedicated Storage path", () => {
  assert.match(callable, /merchant_notifications\//);
  assert.match(callable, /firebasestorage\.googleapis\.com/);
  assert.match(callable, /notification: \{title, body, \.\.\.\(imageUrl \? \{imageUrl\} : \{\}\)\}/);
});

test("merchant FCM tokens are read server-side and never returned", () => {
  assert.match(callable, /readString\(data, "fcmToken", "pushToken"\)/);
  assert.doesNotMatch(callable.slice(callable.indexOf("return {", callable.indexOf("await notificationRef.set")), callable.length), /token:/);
});
