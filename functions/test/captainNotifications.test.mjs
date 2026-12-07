import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

test("captain push notification callable is exported and admin protected", () => {
  assert.match(source, /export const sendCaptainPushNotification = onCall\(/);
  const start = source.indexOf("export const sendCaptainPushNotification = onCall(");
  const end = source.indexOf("function requireOrderId", start);
  assert.ok(start >= 0 && end > start, "callable block should be present");
  const callable = source.slice(start, end);
  assert.match(callable, /await requireAdminUid\(/);
  assert.match(callable, /resolveCaptainAccountStatus\(data\) !== "approved"/);
});

test("captain push sender validates audience and message size", () => {
  assert.match(source, /\["all", "online", "single"\]/);
  assert.match(source, /title\.length > 80/);
  assert.match(source, /body\.length > 500/);
  assert.match(source, /audience === "online" && data\.isOnline !== true/);
});

test("captain push sender uses bounded FCM batches and stores aggregate results", () => {
  assert.match(source, /offset \+= 500/);
  assert.match(source, /messaging\.sendEach\(messages\)/);
  assert.match(source, /collection\("captain_notification_logs"\)/);
  assert.match(source, /successCount/);
  assert.match(source, /failureCount/);
});


test("captain push sender validates and attaches optional Firebase Storage image", () => {
  assert.match(source, /const imageUrl = readString\(payload, "imageUrl"\)\.trim\(\)/);
  assert.match(source, /firebasestorage\.googleapis\.com/);
  assert.match(source, /captain_notifications\//);
  assert.match(source, /notification: \{title, body, \.\.\.\(imageUrl \? \{imageUrl\} : \{\}\)\}/);
  assert.match(source, /hasImage: Boolean\(imageUrl\)/);
});


test("captain push sender stores per-captain outcomes without exposing FCM tokens", () => {
  assert.match(source, /deliveryResults: Array/);
  assert.match(source, /status: sendResponse\.success \? "sent" : "failed"/);
  assert.match(source, /notificationRef\.collection\("recipients"\)/);
  assert.match(source, /errorCode: sendResponse\.success \? null/);
  assert.match(source, /captainName/);
  assert.doesNotMatch(source, /token: recipient\.token,\s*recordedAt/);
});
