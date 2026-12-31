import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const start = source.indexOf("export const sendMerchantPushNotification = onCall(");
const end = source.indexOf("\nfunction requireOrderId", start);
assert.ok(start >= 0 && end > start, "merchant notification callable should be exported");
const callable = source.slice(start, end);
const firestoreRules = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
const storageRules = readFileSync(new URL("../../storage.rules", import.meta.url), "utf8");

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

test("merchant inbox and admin audit log remain owner/admin scoped", () => {
  const merchantMatch = firestoreRules.match(/match \/merchants\/\{merchantId\} \{([\s\S]*?)\n    \}/);
  assert.ok(merchantMatch, "merchant Firestore match should exist");
  assert.match(merchantMatch[1], /match \/notifications\/\{notificationId\}/);
  assert.match(merchantMatch[1], /request\.auth\.uid == merchantId \|\| isAdmin\(\)/);
  assert.match(merchantMatch[1], /hasOnly\(\['isRead', 'readAt'\]\)/);
  assert.match(merchantMatch[1], /allow create, delete: if false/);
  const logMatch = firestoreRules.match(/match \/merchant_notification_logs\/\{notificationId\} \{([\s\S]*?)\n    \}/);
  assert.ok(logMatch, "merchant notification audit log rule should exist");
  assert.match(logMatch[1], /allow get, list: if isAdmin\(\)/);
  assert.match(logMatch[1], /allow create, update, delete: if false/);
});

test("merchant notification images use an admin-only Storage path", () => {
  const match = storageRules.match(/match \/merchant_notifications\/\{allFiles=\*\*\} \{([\s\S]*?)\n    \}/);
  assert.ok(match, "merchant notification image rule should exist");
  assert.match(match[1], /isCaptainNotificationAdmin\(\)/);
  assert.match(match[1], /isValidImageUploadForNotification\(\)/);
});
