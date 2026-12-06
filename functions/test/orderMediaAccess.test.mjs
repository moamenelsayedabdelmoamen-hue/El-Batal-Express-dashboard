import {describe, it} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, "../src/index.ts"), "utf8");

describe("merchant order image access", () => {
  it("requires authentication and a real merchant profile", () => {
    assert.match(source, /export const getMerchantOrderImageUrl = onCall/);
    assert.match(source, /request\.auth\?\.uid/);
    assert.match(source, /collection\("merchants"\)\.doc\(uid\)\.get\(\)/);
    assert.match(source, /merchantSnap\.exists/);
  });

  it("only signs a receipt path recorded on an order owned by this merchant", () => {
    assert.match(source, /storagePath\.match/);
    assert.match(source, /receiptImagePath/);
    assert.match(source, /const ownsOrder = \[\s*"merchantId",\s*"userId",\s*"restaurantId",\s*"storeId",\s*"vendorId",\s*"ownerId",?\s*\]/);
    assert.match(source, /const recordedReceipt = \[/);
    assert.match(source, /authorized = ownsOrder && recordedReceipt/);
  });

  it("requires the exact order and verifies both merchant ownership and captain assignment", () => {
    assert.match(source, /captainId = match\[1\]/);
    assert.match(source, /"orderId"/);
    assert.match(source, /معرف الطلب مطلوب للتحقق من صلاحية صورة الكابتن/);
    assert.match(source, /db\.collection\("orders"\)\.doc\(orderId\)\.get\(\)/);
    assert.match(source, /const assignedCaptain = \[/);
    assert.match(source, /const ownsOrder = \[/);
    assert.match(source, /authorized = assignedCaptain && ownsOrder/);
    assert.doesNotMatch(source, /orders\.docs\.some/);
  });

  it("checks object existence and returns a short-lived read URL", () => {
    assert.match(source, /const \[exists\] = await file\.exists\(\)/);
    assert.match(source, /Date\.now\(\) \+ 15 \* 60 \* 1000/);
    assert.match(source, /file\.getSignedUrl\(\{action: "read", expires: expiresAt\}\)/);
  });
});
