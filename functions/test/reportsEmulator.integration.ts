/**
 * Emulator integration test for the read-only reports callables:
 *  previewMerchantReport  and  previewDailyOrdersAnalytics.
 *
 * Run with the Firebase emulators (auth, functions, firestore):
 *   firebase emulators:exec --only auth,functions,firestore --project demo-elbatal-express \
 *     "functions/node_modules/.bin/tsx functions/test/reportsEmulator.integration.ts"
 *
 * Seeds an admin client and Firestore merchants/orders, then invokes the callables
 * through the Functions emulator and asserts Cairo-day bounds, status
 * classification (incl. multi-word statuses fixed in merchantReports.ts),
 * merchant isolation, and the read-only/dry-run contract.
 */
import assert from "node:assert/strict";
import {initializeApp as adminInitializeApp} from "firebase-admin/app";
import {getAuth as adminGetAuth} from "firebase-admin/auth";
import {getFirestore, Timestamp} from "firebase-admin/firestore";
import {initializeApp as clientInitApp} from "firebase/app";
import {
  getAuth,
  connectAuthEmulator,
  signInWithCustomToken,
  User,
} from "firebase/auth";
import {
  getFunctions,
  connectFunctionsEmulator,
  httpsCallable,
  FunctionsError,
} from "firebase/functions";
import {getCairoDateBounds} from "../lib/dailyOrdersSync.js";

const PROJECT_ID = "demo-elbatal-express";

console.log(`Reports emulator integration test — project: ${PROJECT_ID}`);
console.log(
  `Auth emulator: 127.0.0.1:9099 | Firestore emulator: 127.0.0.1:8085 | Functions emulator: 127.0.0.1:5001`,
);

// Admin SDK connects to the emulators via FIREBASE_*_EMULATOR_HOST env vars
// (set by firebase emulators:exec) and bypasses Firestore security rules —
// used for seeding + verification only.
process.env.FIRESTORE_EMULATOR_HOST ??= "127.0.0.1:8085";
process.env.FIREBASE_AUTH_EMULATOR_HOST ??= "127.0.0.1:9099";

const adminApp = adminInitializeApp({projectId: PROJECT_ID}, "reports-integration-admin");
const adminAuth = adminGetAuth(adminApp);
const adminDb = getFirestore(adminApp);

const PASSWORD = "Password123!";
const DATE_KEY = "2026-12-30"; // Cairo calendar day

let passed = 0;
let failed = 0;

function ok(label: string, fn: () => Promise<unknown>): Promise<void> {
  return fn()
    .then(() => {
      console.log(`PASS: ${label}`);
      passed += 1;
    })
    .catch((err: unknown) => {
      console.log(`FAIL: ${label} — ${err instanceof Error ? err.message : String(err)}`);
      failed += 1;
    });
}

async function expectError(
  label: string,
  fn: () => Promise<unknown>,
  expectedCodeSuffix: string,
): Promise<void> {
  try {
    await fn();
    console.log(`FAIL: ${label} — expected ${expectedCodeSuffix} but call succeeded`);
    failed += 1;
  } catch (err: unknown) {
    const code = (err as FunctionsError)?.code ?? String(err);
    if (String(code).endsWith(expectedCodeSuffix)) {
      console.log(`PASS: ${label} — ${code}`);
      passed += 1;
    } else {
      console.log(`FAIL: ${label} — expected ${expectedCodeSuffix}, got ${code}`);
      failed += 1;
    }
  }
}

// ---------------------------------------------------------------------------
// Seed
// ---------------------------------------------------------------------------

async function seed(): Promise<{verifiedUid: string; unverifiedUid: string}> {
  const {startMs, endMs} = getCairoDateBounds(DATE_KEY);
  console.log(
    `Seeding Cairo day ${DATE_KEY} — bounds: ${new Date(startMs).toISOString()} → ${new Date(
      endMs,
    ).toISOString()}`,
  );

  // Mint IDs through Admin SDK so we control email_verified in the ID token claims.
  const verifiedUid = "reports-verified-admin";
  const unverifiedUid = "reports-unverified-admin";
  await adminAuth.createUser({
    uid: verifiedUid,
    email: "admin@elbatalexpress.com",
    emailVerified: true,
    password: PASSWORD,
    displayName: "مسؤول تقارير",
  });
  await adminAuth.createUser({
    uid: unverifiedUid,
    email: "unverified.reports@example.com",
    emailVerified: false,
    password: PASSWORD,
  });

  await adminDb.collection("merchants").doc("m1").set({
    name: "متجر ألف",
    isActive: true,
    status: "active",
    emailVerified: true,
  });
  await adminDb.collection("merchants").doc("m2").set({
    name: "متجر باء",
    isActive: false,
    status: "inactive",
  });
  await adminDb.collection("merchants").doc("m3").set({
    name: "متجر جيم",
    status: "pending",
    accountStatus: "pending",
  });

  // Orders inside the Cairo day.
  await adminDb.collection("orders").doc("o1").set({
    merchantId: "m1",
    restaurantId: "m1",
    status: "delivered",
    createdAt: Timestamp.fromMillis(startMs + 10_000), // just after Cairo midnight
  });
  // Multi-word status — the bug under fix must classify this as cancelled, not pending.
  await adminDb.collection("orders").doc("o2").set({
    merchantId: "m1",
    restaurantId: "m1",
    status: "merchant cancelled",
    createdAt: Timestamp.fromMillis(startMs + 20_000),
  });
  await adminDb.collection("orders").doc("o3").set({
    merchantId: "m2",
    restaurantId: "m2",
    status: "new",
    createdAt: Timestamp.fromMillis(startMs + 30_000),
  });
  // Order without a known merchant — not attributed to any merchant row.
  await adminDb.collection("orders").doc("o4").set({
    merchantId: "unknown-merchant",
    status: "delivered",
    createdAt: Timestamp.fromMillis(startMs + 40_000),
  });
  // Boundaries: one second before the day, and exactly at next-day midnight — both excluded.
  await adminDb.collection("orders").doc("o5").set({
    merchantId: "m1",
    status: "delivered",
    createdAt: Timestamp.fromMillis(startMs - 1),
  });
  await adminDb.collection("orders").doc("o6").set({
    merchantId: "m1",
    status: "delivered",
    createdAt: Timestamp.fromMillis(endMs),
  });

  return {verifiedUid, unverifiedUid};
}

async function clientAs(uid: string) {
  const app = clientInitApp(
    {
      apiKey: "dummy",
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
      storageBucket: `${PROJECT_ID}.appspot.com`,
      messagingSenderId: "000000000000",
      appId: `1:000000000000:web:reports-integration-${uid}`,
    },
    `reports-client-${uid}`,
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", {disableWarnings: true});
  // Mint a custom token whose ID-token claims carry the seed email/email_verified.
  const token = await adminAuth.createCustomToken(uid, {
    email: uid === "reports-verified-admin" ? "admin@elbatalexpress.com" : "unverified.reports@example.com",
    email_verified: uid === "reports-verified-admin",
  });
  await signInWithCustomToken(auth, token);
  const functions = getFunctions(app, "us-central1");
  connectFunctionsEmulator(functions, "127.0.0.1", 5001, {disableWarnings: true});
  return {auth, functions};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

async function main() {
  const {verifiedUid, unverifiedUid} = await seed();

  const verifiedClient = await clientAs(verifiedUid);
  const unverifiedClient = await clientAs(unverifiedUid);

  const merchantReport = httpsCallable<{date?: string}, unknown>(
    verifiedClient.functions,
    "previewMerchantReport",
  );
  const dailyAnalytics = httpsCallable<{date?: string}, unknown>(
    verifiedClient.functions,
    "previewDailyOrdersAnalytics",
  );

  // ---- Authorization ----
  await ok("verified allowlisted admin can invoke previewMerchantReport", async () => {
    await merchantReport({date: DATE_KEY});
  });
  await expectError(
    "unverified admin is rejected by previewMerchantReport",
    async () => {
      const callable = httpsCallable<{date?: string}, unknown>(
        unverifiedClient.functions,
        "previewMerchantReport",
      );
      await callable({date: DATE_KEY});
    },
    "permission-denied",
  );
  await expectError(
    "unauthenticated call is rejected",
    async () => {
      const app = clientInitApp(
        {
          apiKey: "dummy",
          authDomain: `${PROJECT_ID}.firebaseapp.com`,
          projectId: PROJECT_ID,
          storageBucket: `${PROJECT_ID}.appspot.com`,
          messagingSenderId: "000000000000",
          appId: `1:000000000000:web:reports-integration-unauth`,
        },
        "reports-client-unauth",
      );
      const functions = getFunctions(app, "us-central1");
      connectFunctionsEmulator(functions, "127.0.0.1", 5001, {disableWarnings: true});
      const callable = httpsCallable<{date?: string}, unknown>(
        functions,
        "previewMerchantReport",
      );
      await callable({date: DATE_KEY});
    },
    "unauthenticated",
  );

  // ---- Merchant report correctness ----
  const report = await merchantReport({date: DATE_KEY});
  const data = report.data as Record<string, unknown>;
  assert.equal(data.timezone, "Africa/Cairo");
  assert.equal(data.date, DATE_KEY);
  assert.equal(data.merchantsTotal, 3);
  assert.equal(data.merchantsActive, 1);
  assert.equal(data.merchantsInactive, 1);
  assert.equal(data.merchantsPending, 1);
  assert.equal(data.ordersTotal, 4); // o1..o4 (o5 before day, o6 at boundary excluded)
  assert.equal(data.ordersMatchedToMerchant, 3);
  assert.equal(data.ordersWithoutKnownMerchant, 1); // o4

  const merchants = data.merchants as Array<Record<string, unknown>>;
  const byId = new Map(merchants.map((m) => [String(m.id), m]));
  const m1 = byId.get("m1") as Record<string, unknown>;
  const m2 = byId.get("m2") as Record<string, unknown>;
  assert.ok(m1, "merchant m1 must be present");
  assert.ok(m2, "merchant m2 must be present");
  assert.equal(m1.totalOrders, 2); // o1 delivered, o2 merchant-cancelled
  assert.equal(m1.completedOrders, 1);
  assert.equal(m1.cancelledOrders, 1); // <-- multi-word status classified as cancelled
  assert.equal(m1.pendingOrders, 0);
  assert.equal(m2.totalOrders, 1); // o3 new -> pending
  assert.equal(m2.pendingOrders, 1);

  // ---- Daily orders analytics dry-run ----
  const summary = await dailyAnalytics({date: DATE_KEY});
  const s = summary.data as Record<string, unknown>;
  assert.equal(s.mode, "dry_run");
  assert.equal(s.date, DATE_KEY);
  assert.equal(s.timezone, "Africa/Cairo");
  assert.equal(s.supabaseWrites, 0);
  assert.equal(s.uniqueOrdersRead, 4); // o1..o4 read within the bounded query
  assert.equal(s.firestoreDocumentsRead, 4);
  assert.equal(s.merchantDayRows, 3); // m1, m2, unknown-merchant groups
  assert.equal(s.ordersIncluded, 4); // every order with a merchantId is grouped
  assert.equal(s.ordersSkipped, 0);

  console.log(`RESULT: ${failed === 0 ? "ALL PASS" : `${failed} FAILURES`} (${passed}/${passed + failed})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
