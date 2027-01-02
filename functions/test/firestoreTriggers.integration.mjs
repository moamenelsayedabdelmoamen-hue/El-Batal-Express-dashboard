import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {deleteApp, initializeApp} from "firebase-admin/app";
import {FieldValue, getFirestore} from "firebase-admin/firestore";
import {reverseCaptainWalletInTransaction} from "../lib/index.js";

// This script is only run by firebase emulators:exec. Never point it at production.
const projectId = process.env.GCLOUD_PROJECT || "demo-elbatal-express";
if (!projectId.startsWith("demo-")) {
  throw new Error(`Refusing to run trigger integration tests against non-demo project: ${projectId}`);
}
process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8085";

const app = initializeApp({projectId}, `firestore-trigger-tests-${process.pid}`);
const db = getFirestore(app);
const runId = `${Date.now().toString(36)}_${process.pid}`;
const merchantId = `it_merchant_${runId}`;

async function waitForDocument(ref, predicate, description, timeoutMs = 45_000) {
  const startedAt = Date.now();
  let latest;
  while (Date.now() - startedAt < timeoutMs) {
    const snap = await ref.get();
    latest = snap.data();
    if (snap.exists && predicate(latest)) return latest;
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${description}; last value: ${JSON.stringify(latest)}`);
}

async function seedMerchantAndSubscription() {
  await Promise.all([
    db.collection("merchants").doc(merchantId).set({
      uid: merchantId,
      accountType: "merchant",
      role: "merchant",
      status: "active",
      name: "متجر اختبار التكامل",
      phone: "01000000000",
      logoUrl: "https://example.invalid/test-logo.png",
      latitude: 30.0444,
      longitude: 31.2357,
    }),
    db.collection("subscriptions").doc(merchantId).set({
      merchantId,
      status: "active",
      subscriptionVersion: 1,
      maxCaptains: 2,
      endDate: "2099-12-31",
    }),
  ]);
}

function dispatcherOrder(orderId) {
  return {
    orderId,
    orderNumber: orderId,
    status: "pending",
    dispatchStatus: "searching",
    dispatchAuthority: "dashboard_functions",
    createdByServerFunction: "merchantCreateOrder",
    merchantId,
    restaurantId: merchantId,
    captainId: null,
    driverId: null,
    offeredCaptainId: null,
    offerGeneration: 0,
    pickupLat: 30.0444,
    pickupLng: 31.2357,
    pickupAddress: "عنوان اختبار",
    deliveryAddress: "وجهة اختبار",
    storeName: "متجر اختبار التكامل",
    storePhone: "01000000000",
    storeImage: "https://example.invalid/test-logo.png",
    deliveryFee: 20,
    createdAt: FieldValue.serverTimestamp(),
  };
}

const cleanup = [];
try {
  console.log("1/4 Seed merchant and active subscription");
  await seedMerchantAndSubscription();

  // A known invalid subscription is a permanent business error, not a retry loop.
  const invalidMerchantId = `${merchantId}_expired`;
  cleanup.push(
    db.collection("merchants").doc(invalidMerchantId),
    db.collection("subscriptions").doc(invalidMerchantId)
  );
  await Promise.all([
    db.collection("merchants").doc(invalidMerchantId).set({
      uid: invalidMerchantId,
      accountType: "merchant",
      status: "active",
      name: "متجر اشتراك منتهي",
      phone: "01000000001",
      logoUrl: "https://example.invalid/expired-logo.png",
      latitude: 30.0444,
      longitude: 31.2357,
    }),
    db.collection("subscriptions").doc(invalidMerchantId).set({
      merchantId: invalidMerchantId,
      status: "expired",
      endDate: "2020-01-01",
    }),
  ]);
  const failedOrderId = `it_order_invalid_subscription_${runId}`;
  const failedOrderRef = db.collection("orders").doc(failedOrderId);
  const failedAlertRef = db.collection("notifications").doc(`dispatch_failed_${failedOrderId}`);
  cleanup.push(failedOrderRef, failedAlertRef);
  await failedOrderRef.set({
    ...dispatcherOrder(failedOrderId),
    merchantId: invalidMerchantId,
    restaurantId: invalidMerchantId,
  });
  const failedOrder = await waitForDocument(
    failedOrderRef,
    (data) => data.dispatchStatus === "dispatch_failed",
    "permanent dispatch business error to be recorded"
  );
  assert.equal(failedOrder.dispatchFailureCode, "failed-precondition");
  assert.equal((await failedAlertRef.get()).exists, true);

  console.log("2/4 Test Firestore document-created dispatch trigger");
  const createdOrderId = `it_order_created_${runId}`;
  const createdOrderRef = db.collection("orders").doc(createdOrderId);
  cleanup.push(createdOrderRef);
  const createdAlertRef = db.collection("notifications")
    .doc(`captain_assignment_failed_${createdOrderId}`);
  cleanup.push(createdAlertRef);

  await createdOrderRef.set(dispatcherOrder(createdOrderId));
  const createdOrder = await waitForDocument(
    createdOrderRef,
    (data) => data.dispatchStatus === "no_captains_available",
    "created order to be processed by onOrderCreatedDispatch"
  );
  assert.equal(createdOrder.status, "searching");
  assert.equal(createdOrder.offeredCaptainId, null);
  const createdAlert = await waitForDocument(
    createdAlertRef,
    (data) => data.type === "captain_assignment_failed",
    "admin alert for order with no eligible captains"
  );
  assert.equal(createdAlert.orderId, createdOrderId);
  const alertsForCreatedOrder = await db.collection("notifications")
    .where("orderId", "==", createdOrderId).get();
  assert.equal(alertsForCreatedOrder.size, 1, "Duplicate event deliveries must not duplicate the admin alert");

  console.log("3/4 Test Firestore document-updated dispatch and capacity release triggers");
  // Re-queue the same order. The update trigger should run the dispatcher again.
  await createdOrderRef.update({
    status: "searching",
    dispatchStatus: "searching",
    requeueTestMarker: runId,
    updatedAt: FieldValue.serverTimestamp(),
  });
  const requeuedOrder = await waitForDocument(
    createdOrderRef,
    (data) => data.dispatchStatus === "no_captains_available" &&
      data.requeueTestMarker === runId,
    "re-queued order to be processed by onOrderUpdatedDispatch"
  );
  assert.equal(requeuedOrder.offeredCaptainId, null);

  const capacityOrderId = `it_capacity_order_${runId}`;
  const capacityOrderRef = db.collection("orders").doc(capacityOrderId);
  const capacityRef = db.collection("merchants").doc(merchantId)
    .collection("capacity").doc("current");
  cleanup.push(capacityOrderRef, capacityRef);

  await capacityRef.set({
    merchantId,
    reservedOrderIds: [capacityOrderId],
    activeReservationsCount: 1,
    capacityVersion: 0,
  });
  await capacityOrderRef.set({
    orderId: capacityOrderId,
    orderNumber: capacityOrderId,
    merchantId,
    status: "en_route",
    dispatchStatus: "assigned",
    captainId: "integration_test_captain",
  });
  await capacityOrderRef.update({
    status: "delivered",
    deliveredAt: FieldValue.serverTimestamp(),
  });

  const releasedOrder = await waitForDocument(
    capacityOrderRef,
    (data) => data.capacityReleased === true,
    "terminal order capacity to be released"
  );
  assert.equal(releasedOrder.status, "delivered");
  const afterRelease = await capacityRef.get();
  assert.deepEqual(afterRelease.data().reservedOrderIds, []);
  assert.equal(afterRelease.data().activeReservationsCount, 0);
  assert.equal(afterRelease.data().capacityVersion, 1);

  // A second update after the terminal transition must not release the slot twice.
  await capacityOrderRef.update({postReleaseAuditMarker: runId});
  await delay(1_000);
  const afterDuplicateEvent = await capacityRef.get();
  assert.deepEqual(afterDuplicateEvent.data().reservedOrderIds, []);
  assert.equal(afterDuplicateEvent.data().capacityVersion, 1);

  console.log("4/5 Test deleting a delivered order reverses captain wallet and ledger");
  const walletCaptainId = "it_wallet_captain_" + runId;
  const walletOrderId = "it_wallet_order_" + runId;
  const walletCaptainRef = db.collection("captains").doc(walletCaptainId);
  const walletOrderRef = db.collection("orders").doc(walletOrderId);
  const walletLedgerRef = walletCaptainRef.collection("transactions").doc("delivery_" + walletOrderId);
  const walletDailyRef = walletCaptainRef.collection("daily_wallets").doc("2026-12-31");
  cleanup.push(walletCaptainRef, walletOrderRef, walletLedgerRef, walletDailyRef);

  await Promise.all([
    walletCaptainRef.set({accountType: "captain", walletBalance: 150, totalOrdersCount: 3}),
    walletOrderRef.set({orderId: walletOrderId, captainId: walletCaptainId, status: "delivered"}),
    walletLedgerRef.set({
      orderId: walletOrderId, captainId: walletCaptainId, type: "delivery_earning",
      amount: 50, dayKey: "2026-12-31",
    }),
    walletDailyRef.set({
      captainId: walletCaptainId, dayKey: "2026-12-31", totalEarnings: 80,
      deliveredOrdersCount: 2, balanceAtClose: 150, closingBalance: 150,
    }),
  ]);
  await walletOrderRef.delete();

  const reversalStartedAt = Date.now();
  while (Date.now() - reversalStartedAt < 45_000) {
    const [captainAfterDelete, ledgerAfterDelete, dailyAfterDelete] = await Promise.all([
      walletCaptainRef.get(), walletLedgerRef.get(), walletDailyRef.get(),
    ]);
    if (captainAfterDelete.data()?.walletBalance === 100 &&
        captainAfterDelete.data()?.totalOrdersCount === 2 && !ledgerAfterDelete.exists &&
        dailyAfterDelete.data()?.totalEarnings === 30 &&
        dailyAfterDelete.data()?.deliveredOrdersCount === 1) break;
    await delay(250);
  }
  const [captainAfterDelete, ledgerAfterDelete, dailyAfterDelete] = await Promise.all([
    walletCaptainRef.get(), walletLedgerRef.get(), walletDailyRef.get(),
  ]);
  assert.equal(captainAfterDelete.data()?.walletBalance, 100);
  assert.equal(captainAfterDelete.data()?.totalOrdersCount, 2);
  assert.equal(ledgerAfterDelete.exists, false);
  assert.equal(dailyAfterDelete.data()?.totalEarnings, 30);
  assert.equal(dailyAfterDelete.data()?.deliveredOrdersCount, 1);
  assert.equal(dailyAfterDelete.data()?.balanceAtClose, 100);
  assert.equal(dailyAfterDelete.data()?.closingBalance, 100);

  console.log("5/5 Test Firestore document-created manual subscription trigger");
  const requestId = `it_manual_request_${runId}`;
  const requestRef = db.collection("manual_subscription_requests").doc(requestId);
  const manualNotificationRef = db.collection("notifications")
    .doc(`manual_sub_req_${requestId}`);
  cleanup.push(requestRef, manualNotificationRef);

  await requestRef.set({
    merchantId,
    merchantName: "متجر اختبار التكامل",
    planName: "باقة اختبار",
    amount: 100,
    status: "pending_review",
    createdAt: FieldValue.serverTimestamp(),
  });
  const manualNotification = await waitForDocument(
    manualNotificationRef,
    (data) => data.type === "manual_subscription_request",
    "manual subscription admin notification"
  );
  assert.equal(manualNotification.requestId, requestId);

  assert.equal(manualNotification.amount, 100);

  console.log("6/6 Captain wallet reversal integrity scenarios (FB-006)");

  async function reversalState(suffix, {
    captainBalance = 100,
    ordersCount = 3,
    ledgerAmount = 50,
    dayKey = "2026-12-31",
    monthKey = "2026-12",
    withCaptain = true,
    withDaily = true,
    withMonthly = false,
    withLedger = true,
    ledgerOverrides = {},
  } = {}) {
    const captainId = `it_rev_captain_${suffix}_${runId}`;
    const orderId = `it_rev_order_${suffix}_${runId}`;
    const captainRef = db.collection("captains").doc(captainId);
    const orderRef = db.collection("orders").doc(orderId);
    const ledgerRef = captainRef.collection("transactions").doc("delivery_" + orderId);
    const reversalRef = db.collection("wallet_reversal_events").doc(orderId);
    const dailyRef = withDaily ? captainRef.collection("daily_wallets").doc(dayKey) : null;
    const monthlyRef = withMonthly ? captainRef.collection("monthly_wallets").doc(monthKey) : null;
    cleanup.push(captainRef, orderRef, ledgerRef, reversalRef);
    if (dailyRef) cleanup.push(dailyRef);
    if (monthlyRef) cleanup.push(monthlyRef);
    const sets = [];
    if (withCaptain) {
      sets.push(captainRef.set({accountType: "captain", walletBalance: captainBalance, totalOrdersCount: ordersCount}));
    }
    sets.push(orderRef.set({
      orderId, orderNumber: orderId, status: "delivered", dispatchStatus: "delivered",
      dispatchAuthority: "dashboard_functions",
      createdByServerFunction: "adminCreateOrder", captainId, merchantId,
      restaurantId: merchantId, deliveryFee: 50, createdAt: FieldValue.serverTimestamp(),
    }));
    if (withLedger) {
      sets.push(ledgerRef.set({
        orderId, orderNumber: orderId, merchantId, captainId, type: "delivery_earning",
        grossDeliveryFee: ledgerAmount, platformCommission: 0, amount: ledgerAmount, dayKey, monthKey,
        currency: "EGP", createdAt: FieldValue.serverTimestamp(), ...ledgerOverrides,
      }));
    }
    if (withDaily && dailyRef) {
      sets.push(dailyRef.set({
        captainId, dayKey, totalEarnings: 100, deliveredOrdersCount: 2,
        balanceAtClose: 100, closingBalance: 100, updatedAt: FieldValue.serverTimestamp(),
      }));
    }
    if (withMonthly && monthlyRef) {
      sets.push(monthlyRef.set({
        captainId, monthKey, totalEarnings: 100, deliveredOrdersCount: 2,
        status: "open", openedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      }));
    }
    await Promise.all(sets);
    return {captainRef, orderRef, ledgerRef, reversalRef, dailyRef, monthlyRef, captainId, orderId};
  }

  async function deleteAndWaitForReversal(orderRef, reversalRef, timeoutMs = 45_000) {
    await orderRef.delete();
    return waitForDocument(reversalRef, (data) => Boolean(data), "wallet reversal event", timeoutMs);
  }

  async function getCaptain(ref) {
    const snap = await ref.get();
    return snap.exists ? snap.data() : null;
  }

  // ينفذ منطق العكس مباشرة داخل معاملة Firestore ذرية، دون الاعتماد على مشغل
  // حذف المستند. هذا يسمح باختبار استحقاقية الدوام (idempotency) عبر استدعاء
  // المنطق مرتين لنفس orderId/ captainId والتحقق من أن الرصيد يتغير مرة واحدة فقط.
  async function executeReversal(orderId, captainId) {
    await db.runTransaction(async (transaction) => {
      await reverseCaptainWalletInTransaction(db, transaction, orderId, captainId);
    });
  }

  // 6a. Sufficient balance: full amount applied, balance never negative.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef, dailyRef} = await reversalState("sufficient", {
      captainBalance: 150, ledgerAmount: 50,
    });
    const reversal = await deleteAndWaitForReversal(orderRef, reversalRef);
    const captain = await getCaptain(captainRef);
    const daily = (await dailyRef.get()).data();
    assert.equal(reversal.status, "completed");
    assert.equal(reversal.appliedWalletAmount, 50);
    assert.equal(reversal.unappliedAmount, 0);
    assert.equal(captain.walletBalance, 100);
    assert.equal(captain.totalOrdersCount, 2);
    assert.equal(daily.totalEarnings, 50);
    assert.equal(daily.balanceAtClose, 50);
    assert.equal(daily.closingBalance, 50);
    assert.equal((await ledgerRef.get()).exists, false);
    console.log("   6a sufficient-balance reversal OK");
  }

  // 6b. Insufficient balance: wallet floored at zero, unapplied amount recorded, not debt.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("insufficient", {
      captainBalance: 20, ledgerAmount: 50,
    });
    const reversal = await deleteAndWaitForReversal(orderRef, reversalRef);
    const captain = await getCaptain(captainRef);
    assert.equal(reversal.status, "reconciliation_required");
    assert.equal(reversal.appliedWalletAmount, 20);
    assert.equal(reversal.unappliedAmount, 30);
    assert.equal(reversal.reconciliationReason, "insufficient_wallet_balance");
    assert.equal(captain.walletBalance, 0);
    assert.equal((await ledgerRef.get()).exists, false);
    console.log("   6b insufficient-balance reversal OK");
  }

  // 6c. Pre-existing negative balance normalized to zero, anomaly recorded.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("negative", {
      captainBalance: -40, ledgerAmount: 50,
    });
    const reversal = await deleteAndWaitForReversal(orderRef, reversalRef);
    const captain = await getCaptain(captainRef);
    assert.equal(reversal.status, "reconciliation_required");
    assert.equal(reversal.captainBalanceAnomaly, true);
    assert.equal(reversal.unappliedAmount, 50);
    assert.equal(captain.walletBalance, 0);
    console.log("   6c pre-existing-negative-balance OK");
  }

  // 6d. Invalid ledger amounts: no balance change, ledger preserved.
  for (const amount of [NaN, Infinity, 0, -10, "not-a-number"]) {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState(`invalid-${String(amount)}`, {
      captainBalance: 100, ledgerAmount: amount,
    });
    await deleteAndWaitForReversal(orderRef, reversalRef);
    const reversal = await reversalRef.get();
    const captain = await getCaptain(captainRef);
    assert.equal(reversal.data().status, "invalid_ledger");
    assert.equal(captain.walletBalance, 100);
    assert.equal((await ledgerRef.get()).exists, true);
    console.log(`   6d invalid-ledger-amount(${String(amount)}) OK`);
  }

  // 6e. Wrong ledger type: no reversal, ledger preserved.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("wrongtype", {
      captainBalance: 100, ledgerAmount: 50, ledgerOverrides: {type: "refund_adjustment"},
    });
    await deleteAndWaitForReversal(orderRef, reversalRef);
    const reversal = await reversalRef.get();
    assert.equal(reversal.data().status, "invalid_ledger");
    assert.equal((await getCaptain(captainRef)).walletBalance, 100);
    assert.equal((await ledgerRef.get()).exists, true);
    console.log("   6e wrong-ledger-type OK");
  }

  // 6f. Ledger orderId mismatch: no reversal, ledger preserved.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("orderidmismatch", {
      captainBalance: 100, ledgerAmount: 50, ledgerOverrides: {orderId: "some_other_order"},
    });
    await deleteAndWaitForReversal(orderRef, reversalRef);
    const reversal = await reversalRef.get();
    assert.equal(reversal.data().status, "invalid_ledger");
    assert.equal((await getCaptain(captainRef)).walletBalance, 100);
    assert.equal((await ledgerRef.get()).exists, true);
    console.log("   6f ledger-orderId-mismatch OK");
  }

  // 6g. Missing ledger: durable missing_ledger event, no balance change, no amount invented.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("ledgermissing", {
      captainBalance: 100, withLedger: false,
    });
    // استدعاء منطق العكس مباشرة داخل معاملة ذرية (لا يعتمد على حذف مستند الأمر).
    await executeReversal(orderRef.id, captainRef.id);
    const reversal = await reversalRef.get();
    assert.equal(reversal.exists, true, "يجب كتابة سجل دائم حتى عند غياب السجل");
    assert.equal(reversal.data().status, "missing_ledger");
    assert.equal(reversal.data().missingLedger, true);
    assert.equal(reversal.data().orderId, orderRef.id);
    assert.equal(reversal.data().captainId, captainRef.id);
    // لا يُسجل amount عند غياب السجل الموثوق: المبلغ غير معروف، وليس صفرًا موثوقًا.
    assert.equal(reversal.data().amountKnown, false, "يجب تعيين amountKnown=false عند فقدان السجل");
    assert.equal(reversal.data().amount, undefined, "لا يُسجل حقل amount عند غياب السجل الموثوق");
    assert.equal(reversal.data().appliedWalletAmount, 0);
    assert.equal(reversal.data().unappliedAmount, 0);
    assert.equal(reversal.data().reconciliationReason, "missing_delivery_ledger");
    // لا سجل أرباح أصلي موجود أصلاً، والرصيد لم يتغير.
    assert.equal((await ledgerRef.get()).exists, false);
    assert.equal((await getCaptain(captainRef)).walletBalance, 100);
    console.log("   6g missing-ledger-durable-event OK");
  }

  // 6l. Original ledger archive: complete copy preserved in reversal event, active ledger deleted.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("archive", {
      captainBalance: 150, ledgerAmount: 50,
    });
    // capturing original ledger data before reversal
    const originalLedger = (await ledgerRef.get()).data();
    await executeReversal(orderRef.id, captainRef.id);
    const reversal = await reversalRef.get();
    assert.equal(reversal.data().status, "completed");
    // الأرشيف موجود ويحتوي على نسخة كاملة من البيانات الأصلية.
    const archived = reversal.data().originalLedger;
    assert.ok(archived && typeof archived === "object", "يجب أن يحتوي سجل العكس على أرشيف السجل الأصلي");
    assert.equal(archived.orderId, orderRef.id);
    assert.equal(archived.captainId, captainRef.id);
    assert.equal(archived.type, "delivery_earning");
    assert.equal(archived.amount, 50);
    assert.equal(archived.currency, "EGP");
    assert.equal(archived.dayKey, "2026-12-31");
    assert.equal(archived.monthKey, "2026-12");
    // جميع الحقول التي يكتبها confirmDelivery يجب أن تكون محفوظة في الأرشيف.
    assert.equal(archived.orderNumber, orderRef.id);
    assert.equal(archived.merchantId, merchantId);
    assert.equal(archived.grossDeliveryFee, 50);
    assert.equal(archived.platformCommission, 0);
    assert.ok(archived.createdAt, "يجب حفظ createdAt من السجل الأصلي");
    // السجل النشط محذوف بعد الأرشفة الذرية.
    assert.equal((await ledgerRef.get()).exists, false);
    assert.equal((await getCaptain(captainRef)).walletBalance, 100);
    console.log("   6l original-ledger-archived OK");
  }

  // 6m. No double-counting: after reversal, no delivery_earning transaction remains for the order.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("nodouble", {
      captainBalance: 150, ledgerAmount: 50,
    });
    await executeReversal(orderRef.id, captainRef.id);
    const txSnap = await captainRef.collection("transactions")
      .where("type", "==", "delivery_earning")
      .where("orderId", "==", orderRef.id)
      .get();
    assert.equal(txSnap.empty, true, "لا يجب أن يبقى سجل أرباح للتطلب المعكوس");
    assert.equal((await getCaptain(captainRef)).walletBalance, 100);
    console.log("   6m no-double-counting-after-reversal OK");
  }

  // 6n. Missing captain reference: order deleted without valid captainId.
  // Creates a durable missing_captain_reference audit event; no wallet change; idempotent.
  {
    const captainId = `it_rev_captain_nocaptain_${runId}`;
    const orderId = `it_rev_order_nocaptain_${runId}`;
    const captainRef = db.collection("captains").doc(captainId);
    const orderRef = db.collection("orders").doc(orderId);
    const reversalRef = db.collection("wallet_reversal_events").doc(orderId);
    cleanup.push(captainRef, orderRef, reversalRef);

    // Order with no captainId field at all.
    await orderRef.set({
      orderId, orderNumber: orderId, status: "delivered", dispatchStatus: "delivered",
      dispatchAuthority: "dashboard_functions",
      createdByServerFunction: "adminCreateOrder", merchantId,
      restaurantId: merchantId, deliveryFee: 50, createdAt: FieldValue.serverTimestamp(),
    });

    await executeReversal(orderId, "");
    const reversal = await reversalRef.get();
    assert.equal(reversal.exists, true);
    assert.equal(reversal.data().status, "missing_captain_reference");
    assert.equal(reversal.data().missingCaptainReference, true);
    assert.equal(reversal.data().orderId, orderId);
    assert.equal(reversal.data().captainId, null);
    assert.equal(reversal.data().amountKnown, false);
    assert.equal(reversal.data().amount, undefined);
    assert.equal(reversal.data().currency, undefined);
    assert.equal(reversal.data().appliedWalletAmount, 0);
    assert.equal(reversal.data().unappliedAmount, 0);
    assert.equal(reversal.data().reconciliationReason, "order_has_no_valid_captain_reference");
    // لا محفظة ولا aggregate تأثرت.
    assert.equal((await captainRef.get()).exists, false);
    console.log("   6n missing-captain-reference OK");
  }

  // 6o. Real concurrency: two simultaneous reversal executions for the same orderId/captainId.
  // Must result in exactly one wallet debit and one reversal event.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("concurrent", {
      captainBalance: 150, ledgerAmount: 50,
    });
    await Promise.all([
      executeReversal(orderRef.id, captainRef.id),
      executeReversal(orderRef.id, captainRef.id),
    ]);
    const captain = await getCaptain(captainRef);
    assert.equal(captain.walletBalance, 100, "الرصيد يجب أن يُخصم مرة واحدة فقط");
    const reversal = await reversalRef.get();
    assert.equal(reversal.data().status, "completed");
    assert.equal(reversal.data().appliedWalletAmount, 50, "مبلغ العكس لا يجب أن يتضاعف");
    assert.equal(reversal.data().unappliedAmount, 0);
    // السجل الأصلي محفوظ في الأرشيف، والسجل النشط محذوف.
    assert.ok(reversal.data().originalLedger, "الأرشيف يجب أن يكون مكتملاً");
    assert.equal((await ledgerRef.get()).exists, false, "السجل النشط يُحذف بعد الأرشفة");
    // لا رصيد سالب.
    assert.ok(captain.walletBalance >= 0);
    console.log("   6o concurrent-reversal-single-debit OK");
  }

  // 6h. Captain document missing: ledger preserved, durable reconciliation event.
  {
    const {orderRef, ledgerRef, reversalRef} = await reversalState("captainmissing", {
      captainBalance: 100, ledgerAmount: 50, withCaptain: false,
    });
    await deleteAndWaitForReversal(orderRef, reversalRef);
    const reversal = await reversalRef.get();
    assert.equal(reversal.data().status, "reconciliation_required");
    assert.equal(reversal.data().captainMissing, true);
    assert.equal((await ledgerRef.get()).exists, true);
    console.log("   6h captain-missing-ledger-preserved OK");
  }

  // 6i. Duplicate reversal execution: balance changes once, single reversal record.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("duplicate", {
      captainBalance: 150, ledgerAmount: 50,
    });
    // التنفيذ الأول
    await executeReversal(orderRef.id, captainRef.id);
    let captain = await getCaptain(captainRef);
    assert.equal(captain.walletBalance, 100);
    let reversal = await reversalRef.get();
    assert.equal(reversal.data().status, "completed");
    assert.equal(reversal.data().appliedWalletAmount, 50);
    assert.equal(reversal.data().unappliedAmount, 0);
    assert.equal((await ledgerRef.get()).exists, false);
    // التنفيذ الثاني لنفس orderId/ captainId: يجب أن يكون لا-op بسبب العلامة المتينة.
    await executeReversal(orderRef.id, captainRef.id);
    captain = await getCaptain(captainRef);
    assert.equal(captain.walletBalance, 100, "الرصيد لا يجب أن يتغير في التنفيذ الثاني");
    reversal = await reversalRef.get();
    assert.equal(reversal.data().status, "completed");
    assert.equal(reversal.data().appliedWalletAmount, 50, "تفاصيل السجل لا يجب أن تتضاعف");
    assert.equal(reversal.data().unappliedAmount, 0);
    console.log("   6i duplicate-reversal-single-adjustment OK");
  }

  // 6j. Retry after completed reversal: no-op, record unchanged.
  {
    const {captainRef, orderRef, reversalRef} = await reversalState("retry", {
      captainBalance: 150, ledgerAmount: 50,
    });
    await executeReversal(orderRef.id, captainRef.id);
    assert.equal((await getCaptain(captainRef)).walletBalance, 100);
    const first = (await reversalRef.get()).data();
    assert.equal(first.status, "completed");
    assert.equal(first.appliedWalletAmount, 50);
    // إعادة المحاولة بعد الانتهاء: لا تغيير.
    await executeReversal(orderRef.id, captainRef.id);
    assert.equal((await getCaptain(captainRef)).walletBalance, 100);
    const again = (await reversalRef.get()).data();
    assert.equal(again.status, "completed");
    assert.equal(again.appliedWalletAmount, 50);
    assert.equal(again.unappliedAmount, 0);
    console.log("   6j retry-after-completed-noop OK");
  }

  // 6k. Retry after missing_ledger: no double debit, single missing_ledger record.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("missingretry", {
      captainBalance: 100, withLedger: false,
    });
    await executeReversal(orderRef.id, captainRef.id);
    let reversal = await reversalRef.get();
    assert.equal(reversal.data().status, "missing_ledger");
    assert.equal((await getCaptain(captainRef)).walletBalance, 100);
    // إعادة المحاولة بعد فقدان السجل: لا خصم مزدوج، سجل واحد فقط.
    await executeReversal(orderRef.id, captainRef.id);
    reversal = await reversalRef.get();
    assert.equal(reversal.data().status, "missing_ledger");
    assert.equal((await getCaptain(captainRef)).walletBalance, 100);
    assert.equal(reversal.data().appliedWalletAmount, 0);
    assert.equal(reversal.data().unappliedAmount, 0);
    assert.equal((await ledgerRef.get()).exists, false);
    console.log("   6k missing-ledger-retry-no-double-debit OK");
  }

  // 6p. Real delete path via emulator: order with no valid captainId -> missing_captain_reference.
  // Deletes the order document for real, waits for the onOrderDeletedReverseCaptainWallet trigger,
  // asserts no wallet/aggregate is touched, and that re-execution creates no duplicate record or debit.
  {
    const captainId = `it_rev_captain_realdelete_${runId}`;
    const orderId = `it_rev_order_realdelete_${runId}`;
    const captainRef = db.collection("captains").doc(captainId);
    const orderRef = db.collection("orders").doc(orderId);
    const reversalRef = db.collection("wallet_reversal_events").doc(orderId);
    cleanup.push(captainRef, orderRef, reversalRef);

    // Order with no captainId field at all.
    await orderRef.set({
      orderId, orderNumber: orderId, status: "delivered", dispatchStatus: "delivered",
      dispatchAuthority: "dashboard_functions",
      createdByServerFunction: "adminCreateOrder", merchantId,
      restaurantId: merchantId, deliveryFee: 50, createdAt: FieldValue.serverTimestamp(),
    });

    const reversal = await deleteAndWaitForReversal(orderRef, reversalRef);
    assert.ok(reversal, "يجب إنشاء حدث عكس عبر الحذف الحقيقي عبر المحاكي");
    assert.equal(reversal.status, "missing_captain_reference");
    assert.equal(reversal.missingCaptainReference, true);
    assert.equal(reversal.captainId, null);
    assert.equal(reversal.amountKnown, false);
    assert.equal(reversal.appliedWalletAmount, 0);
    assert.equal(reversal.unappliedAmount, 0);
    // لا محفظة ولا aggregate تأثرت (لا يوجد captain document).
    assert.equal((await captainRef.get()).exists, false);
    // إعادة التنفيذ لا تنشئ خصمًا أو سجلًا مكررًا.
    await executeReversal(orderId, "");
    const again = await reversalRef.get();
    assert.equal(again.data().status, "missing_captain_reference");
    console.log("   6p real-delete-missing-captain-reference OK");
  }

  // 6q. Archive completeness: originalLedger matches the pre-delete ledger document field-for-field.
  // Every financial, identifying, and temporal field written by confirmDelivery must be preserved.
  {
    const {captainRef, orderRef, ledgerRef, reversalRef} = await reversalState("archivecompare", {
      captainBalance: 200, ledgerAmount: 75,
    });
    // Capture the original ledger document before deletion.
    const originalLedgerDoc = (await ledgerRef.get()).data();
    assert.ok(originalLedgerDoc, "يجب أن يكون السجل الأصلي موجودًا قبل الحذف");

    await deleteAndWaitForReversal(orderRef, reversalRef);
    const reversal = await reversalRef.get();
    const archived = reversal.data().originalLedger;
    assert.ok(archived && typeof archived === "object", "يجب أن يحتوي سجل العكس على أرشيف السجل الأصلي");

    const expectedFields = [
      "orderId", "orderNumber", "merchantId", "captainId", "type",
      "grossDeliveryFee", "platformCommission", "amount", "currency",
      "dayKey", "monthKey", "createdAt",
    ];
    for (const field of expectedFields) {
      assert.ok(field in archived, `يجب أرشفة الحقل ${field}`);
      const expected = originalLedgerDoc[field];
      const actual = archived[field];
      // حقول التوقيت من Firestore تُقارن بالقيمة (toMillis)، لا بالمرجع (===) لأن كل قراءة تُنشئ مثيلاً جديداً.
      if (field === "createdAt" && expected && typeof expected.toMillis === "function") {
        assert.ok(actual && typeof actual.toMillis === "function", `الحقل ${field} يجب أن يكون Timestamp`);
        assert.equal(actual.toMillis(), expected.toMillis(), `الحقل ${field} يجب أن يطابق السجل الأصلي بالقيمة`);
      } else {
        assert.equal(actual, expected, `الحقل ${field} يجب أن يطابق السجل الأصلي`);
      }
    }
    // السجل النشط محذوف بعد الأرشفة الذرية في نفس المعاملة.
    assert.equal((await ledgerRef.get()).exists, false);
    assert.equal((await getCaptain(captainRef)).walletBalance, 125);
    console.log("   6q archive-completeness-matches-original-ledger OK");
  }

  console.log("PASS: Firestore create/update/delete triggers, captain wallet reversal, permanent-error handling, capacity release, and manual-subscription alert");
} finally {
  await Promise.all(cleanup.map((ref) => ref.delete().catch(() => undefined)));
  await Promise.all([
    db.collection("merchants").doc(merchantId).delete().catch(() => undefined),
    db.collection("subscriptions").doc(merchantId).delete().catch(() => undefined),
  ]);
  await deleteApp(app);
}
