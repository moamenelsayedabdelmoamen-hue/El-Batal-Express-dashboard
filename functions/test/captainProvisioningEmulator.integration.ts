import assert from 'node:assert/strict';
import {initializeApp as adminInitializeApp} from 'firebase-admin/app';
import {getAuth as adminGetAuth} from 'firebase-admin/auth';
import {getFirestore as adminGetFirestore} from 'firebase-admin/firestore';
import {initializeApp as clientInitApp} from 'firebase/app';
import {getAuth, connectAuthEmulator, signInWithEmailAndPassword, signOut} from 'firebase/auth';
import {getFunctions, connectFunctionsEmulator, httpsCallable} from 'firebase/functions';

const PROJECT_ID = 'demo-el-batal-express';

console.log(`Firebase Emulator integration test — project: ${PROJECT_ID}`);
console.log(`Auth emulator: 127.0.0.1:9099 | Firestore emulator: 127.0.0.1:8085 | Functions emulator: 127.0.0.1:5001`);

// Admin SDK connects to the emulators via FIREBASE_*_EMULATOR_HOST env vars
// (set by firebase emulators:exec) and bypasses Firestore security rules —
// used for setup + verification only.
const adminApp = adminInitializeApp({projectId: PROJECT_ID});
const adminAuth = adminGetAuth(adminApp);
const adminDb = adminGetFirestore(adminApp);

// Client SDK signs in and invokes adminCreateCaptain through the Functions emulator.
const clientApp = clientInitApp({
  apiKey: 'dummy',
  authDomain: `${PROJECT_ID}.firebaseapp.com`,
  projectId: PROJECT_ID,
  storageBucket: `${PROJECT_ID}.appspot.com`,
  messagingSenderId: '000000000000',
  appId: `1:000000000000:web:dummy`,
}, 'integration');
const auth = getAuth(clientApp);
connectAuthEmulator(auth, 'http://127.0.0.1:9099');
const functions = getFunctions(clientApp, 'us-central1');
connectFunctionsEmulator(functions, '127.0.0.1', 5001);
const adminCreateCaptain = httpsCallable(functions, 'adminCreateCaptain');

let passed = 0;
let failed = 0;
let firstCaptainUid: string | undefined;

const BASE_CAPTAIN = {
  name: 'أحمد محمود',
  email: 'ahmed.m@example.com',
  phone: '01234567890',
  vehicleType: 'نقل خفيف',
  address: 'القاهرة، مصر',
  profileImage: 'https://example.com/avatar.png',
};

const PASSWORD = 'Password123!';

async function signInAs(email: string) {
  const {user} = await signInWithEmailAndPassword(auth, email, PASSWORD);
  return user;
}

async function expectError(label: string, fn: () => Promise<unknown>, expectedCode: string) {
  try {
    await fn();
    console.log(`FAIL: ${label} — expected ${expectedCode} but call succeeded`);
    failed++;
  } catch (err: any) {
    const code = err?.code ?? String(err);
    if (code === expectedCode) {
      console.log(`PASS: ${label} — ${code}`);
      passed++;
    } else {
      console.log(`FAIL: ${label} — expected ${expectedCode}, got ${code}`);
      failed++;
    }
  }
}

async function ok(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    console.log(`PASS: ${label}`);
    passed++;
  } catch (err: any) {
    console.log(`FAIL: ${label} — ${err?.message ?? String(err)}`);
    failed++;
  }
}

async function countCaptainDocs(): Promise<number> {
  const snap = await adminDb.collection('captains').get();
  return snap.size;
}

async function countAuthUsers(): Promise<number> {
  const all = await adminAuth.listUsers();
  return all.users.length;
}

async function main() {
  // --- Setup: one verified active admin in emulator Auth + Firestore ---
  const adminUser = await adminAuth.createUser({
    email: 'admin@elbatalexpress.com',
    password: PASSWORD,
    emailVerified: true,
    displayName: 'Express Admin',
  });
  const ADMIN_UID = adminUser.uid;
  await adminDb.collection('admins').doc(ADMIN_UID).set({
    role: 'admin',
    status: 'active',
    emailVerified: true,
    email: 'admin@elbatalexpress.com',
    name: 'Express Admin',
  });
  console.log(`Admin user created: ${ADMIN_UID}`);

  // --- T1: success case ---
  await signInAs('admin@elbatalexpress.com');
  await ok('success: adminCreateCaptain provisions a pending captain', async () => {
    const result = await adminCreateCaptain({...BASE_CAPTAIN, idempotencyKey: 'key_demo_001'});
    const d = (result as {data: any}).data;
    assert.strictEqual(d.success, true);
    assert.match(d.captainUid, /^capt_[0-9a-f]{32}$/);
    assert.strictEqual(d.captainId, d.captainUid);
    assert.strictEqual(d.isReplay, false);
    assert.strictEqual(d.provisioningStatus, 'pending');
    assert.strictEqual(d.isApproved, false);
    assert.strictEqual(d.emailVerified, false);
    assert.strictEqual(d.canReceiveOrders, false);
    assert.strictEqual(d.resetEmailRequired, true);
    assert.strictEqual(d.email, BASE_CAPTAIN.email);
    firstCaptainUid = d.captainUid;

    // Auth account created exactly once, email matches, not verified.
    const authUser = await adminAuth.getUser(d.captainUid);
    assert.strictEqual(authUser.email, BASE_CAPTAIN.email);
    assert.strictEqual(authUser.emailVerified, false);
    // No password was accepted from the dashboard — passwordHash must be absent/empty.
    assert.ok(
      !authUser.passwordHash,
      `captain Auth account must have no passwordHash, got: ${authUser.passwordHash ?? '<empty>'}`
    );

    // Firestore captain profile exists at captains/{uid}, UIDs aligned.
    const capSnap = await adminDb.collection('captains').doc(d.captainUid).get();
    assert.ok(capSnap.exists, 'captains/{uid} document should exist');
    const cap = capSnap.data();
    if (!cap) throw new Error('captains/{uid} document data should exist');
    assert.strictEqual(cap.uid, d.captainUid);
    assert.strictEqual(cap.accountType, 'captain');
    assert.strictEqual(cap.role, 'captain');
    assert.strictEqual(cap.accountStatus, 'pending');
    assert.strictEqual(cap.status, 'pending');
    assert.strictEqual(cap.isApproved, false);
    assert.strictEqual(cap.emailVerified, false);
    assert.strictEqual(cap.canReceiveOrders, false);
    assert.strictEqual(cap.createdBy, ADMIN_UID);
    assert.strictEqual(cap.createdVia, 'adminCreateCaptain');
    // No password material may be stored in the Firestore captain document.
    assert.strictEqual(cap.password, undefined, 'captain doc must not contain password');
    assert.strictEqual(cap.passwordHash, undefined, 'captain doc must not contain passwordHash');
    assert.strictEqual(cap.passwordSalt, undefined, 'captain doc must not contain passwordSalt');
  });

  // --- T2: idempotency replay (same key, same payload) ---
  await ok('idempotency: same key + same payload replays the same captain', async () => {
    const result = await adminCreateCaptain({...BASE_CAPTAIN, idempotencyKey: 'key_demo_001'});
    const d = (result as {data: any}).data;
    assert.strictEqual(d.isReplay, true);
    assert.strictEqual(d.captainUid, firstCaptainUid);
    assert.strictEqual(d.captainId, firstCaptainUid);
    assert.strictEqual(d.email, BASE_CAPTAIN.email);
  });

  // --- T3: idempotency conflict (same key, different field) ---
  await ok('idempotency conflict: same key + different payload is rejected', async () => {
    // assert.rejects throws AssertionError if the call does NOT reject,
    // so a successful call fails this test explicitly — it is never logged as success.
    await assert.rejects(
      adminCreateCaptain({...BASE_CAPTAIN, name: 'مستخدم مختلف', idempotencyKey: 'key_demo_001'}),
      (err: any) => {
        // captainProvisioningService.ts throws DomainHttpsError("invalid-argument",
        // "مفتاح منع التكرار مستخدم لطلب يختلف عن الطلب الأصلي.") when the stored
        // requestHash differs from the new payload hash.
        const code = err?.code ?? String(err);
        assert.strictEqual(code, 'functions/invalid-argument', `expected functions/invalid-argument, got ${code}`);
        return true;
      },
      'expected idempotency conflict to be rejected with functions/invalid-argument'
    );

    // No additional Auth account created by the conflicting call.
    const authCountAfterConflict = await countAuthUsers();
    assert.strictEqual(authCountAfterConflict, 2, 'conflicting idempotency key must not create a new Auth account');

    // No additional captain document created by the conflicting call.
    const captainCountAfterConflict = await countCaptainDocs();
    assert.strictEqual(captainCountAfterConflict, 1, 'conflicting idempotency key must not create a new captain document');
  });

  // --- T4: unauthenticated ---
  await signOut(auth);
  await expectError(
    'unauthenticated: call without auth is rejected',
    () => adminCreateCaptain({...BASE_CAPTAIN, idempotencyKey: 'key_unauth_001'}),
    'functions/unauthenticated'
  );

  // --- T5: unverified email (isolated: user HAS an active admin doc) ---
  // Create an unverified email user WITH an admins/{uid} document so the rejection
  // is specifically due to token.email_verified === false, not due to a missing
  // admin profile or a wrong role/status.
  const unverifiedUser = await adminAuth.createUser({
    email: 'unverified.admin@example.com',
    password: PASSWORD,
    emailVerified: false,
    displayName: 'Unverified Admin',
  });
  await adminDb.collection('admins').doc(unverifiedUser.uid).set({
    role: 'admin',
    status: 'active',
    emailVerified: true,
    email: 'unverified.admin@example.com',
  });
  await signInAs('unverified.admin@example.com');
  await expectError(
    'unverified email: call is rejected with permission-denied (isolated from admin-doc failure)',
    () => adminCreateCaptain({...BASE_CAPTAIN, idempotencyKey: 'key_unverified_001'}),
    'functions/permission-denied'
  );

  // --- T6: non-admin role ---
  const nonAdminUser = await adminAuth.createUser({
    email: 'notadmin@example.com',
    password: PASSWORD,
    emailVerified: true,
    displayName: 'Not Admin',
  });
  await adminDb.collection('admins').doc(nonAdminUser.uid).set({
    role: 'captain',
    status: 'active',
    emailVerified: true,
    email: 'notadmin@example.com',
  });
  await signInAs('notadmin@example.com');
  await expectError(
    'non-admin role: call is rejected with permission-denied',
    () => adminCreateCaptain({...BASE_CAPTAIN, idempotencyKey: 'key_nonadmin_001'}),
    'functions/permission-denied'
  );

  // --- T7: inactive (suspended) admin ---
  const suspendedUser = await adminAuth.createUser({
    email: 'suspended@example.com',
    password: PASSWORD,
    emailVerified: true,
    displayName: 'Suspended Admin',
  });
  await adminDb.collection('admins').doc(suspendedUser.uid).set({
    role: 'admin',
    status: 'suspended',
    emailVerified: true,
    email: 'suspended@example.com',
  });
  await signInAs('suspended@example.com');
  await expectError(
    'suspended admin: call is rejected with permission-denied',
    () => adminCreateCaptain({...BASE_CAPTAIN, idempotencyKey: 'key_inactive_001'}),
    'functions/permission-denied'
  );

  // --- T8: duplicate email ---
  await signInAs('admin@elbatalexpress.com');
  await expectError(
    'duplicate email: already-exists',
    () => adminCreateCaptain({...BASE_CAPTAIN, email: BASE_CAPTAIN.email, idempotencyKey: 'key_dup_001'}),
    'functions/already-exists'
  );
  // The email must still belong to exactly one Auth account (the T1 captain).
  const allUsers = await adminAuth.listUsers();
  const matchingEmails = allUsers.users.filter((u) => u.email === BASE_CAPTAIN.email);
  assert.strictEqual(matchingEmails.length, 1, 'duplicate email must not create a second Auth account');

  // --- T9: final counts after all idempotency scenarios ---
  const finalAuthCount = await countAuthUsers();
  const finalCaptainCount = await countCaptainDocs();
  console.log(`\nFinal Auth users: ${finalAuthCount}`);
  console.log(`Final captain documents: ${finalCaptainCount}`);
  // Expected Auth users: admin + T1 captain + unverified + non-admin + suspended = 5.
  assert.strictEqual(finalAuthCount, 5, 'expected exactly 5 Auth users after all scenarios');
  // Expected captain documents: exactly 1 (T1). Replay and conflict add none.
  assert.strictEqual(finalCaptainCount, 1, 'expected exactly 1 captain document after all scenarios');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('UNCAUGHT:', err);
  process.exit(1);
});
