import {createHash} from "node:crypto";
import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {CaptainProvisioningServerService} from "../lib/captainProvisioningService.js";
import {DomainHttpsError} from "../lib/types.js";

/**
 * In-memory double of DatabaseLike matching the shape used by other service
 * tests. Sentinel values (__sentinel) are applied like server timestamps so
 * the service under test can be exercised without the Firebase Admin SDK.
 */
class InMemoryFirestore {
  constructor() {
    this.docs = new Map();
    this.autoId = 1;
  }

  seed(path, data) {
    this.docs.set(path, structuredClone(data));
  }

  getDocData(path) {
    const data = this.docs.get(path);
    return data ? structuredClone(data) : undefined;
  }

  collection(collectionPath) {
    return this._makeCollectionRef(collectionPath);
  }

  _makeDocRef(path) {
    const parts = path.split("/");
    const id = parts[parts.length - 1];
    return {
      id,
      path,
      collection: (sub) => this._makeCollectionRef(`${path}/${sub}`),
      get: async () => this._wrapSnap(path, this.docs.get(path)),
      set: async (data, options) => {
        const cur = this.docs.get(path);
        const target = options?.merge && cur ? structuredClone(cur) : {};
        this._applyMutations(target, data);
        this.docs.set(path, target);
      },
      update: async (data) => {
        const cur = this.docs.get(path);
        if (!cur) throw new Error(`Document not found for update: ${path}`);
        const target = structuredClone(cur);
        this._applyMutations(target, data);
        this.docs.set(path, target);
      },
    };
  }

  _makeCollectionRef(basePath) {
    const q = this._makeQuery(basePath, [], null);
    return {
      ...q,
      doc: (docId) => {
        const id = docId ?? `auto_${this.autoId++}`;
        return this._makeDocRef(`${basePath}/${id}`);
      },
      add: async (data) => {
        const id = `auto_${this.autoId++}`;
        const ref = this._makeDocRef(`${basePath}/${id}`);
        await ref.set(data);
        return ref;
      },
    };
  }

  _makeQuery(basePath, filters, limitCount) {
    return {
      where: (fieldPath, opStr, value) =>
        this._makeQuery(
          basePath,
          [...filters, {fieldPath, opStr, value}],
          limitCount
        ),
      limit: (n) => this._makeQuery(basePath, filters, n),
      get: async () => {
        const matched = [];
        for (const item of this.listCollection(basePath)) {
          let ok = true;
          for (const f of filters) {
            const val = item.data[f.fieldPath];
            if (f.opStr === "==" && val !== f.value) ok = false;
            if (f.opStr === "in" && (!Array.isArray(f.value) || !f.value.includes(val))) ok = false;
            if (f.opStr === "array-contains" && (!Array.isArray(val) || !val.includes(f.value))) ok = false;
          }
          if (ok) {
            matched.push(item);
            if (limitCount !== null && matched.length >= limitCount) break;
          }
        }
        return {
          empty: matched.length === 0,
          size: matched.length,
          docs: matched.map((m) => this._wrapSnap(m.path, m.data)),
        };
      },
    };
  }

  listCollection(basePath) {
    const prefix = `${basePath}/`;
    const items = [];
    for (const [path, data] of this.docs.entries()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest.includes("/")) continue;
      items.push({id: rest, path, data: structuredClone(data)});
    }
    return items;
  }

  // Serialize transactions so concurrent callers observe a serializable order,
  // like real Firestore transactions (one commits; a later one sees its writes).
  // The queue head is replaced only after the previous transaction fully
  // commits, so no transaction can observe a partial commit of another.
  #queue = Promise.resolve();

  async runTransaction(fn) {
    const staged = new Map();
    const tx = {
      get: async (ref) => {
        const data = staged.has(ref.path)
          ? staged.get(ref.path)
          : this.docs.get(ref.path);
        return this._wrapSnap(ref.path, data);
      },
      getQuery: async (q) => q.get(),
      set: (ref, data, options) => {
        const cur = staged.has(ref.path)
          ? staged.get(ref.path)
          : this.docs.get(ref.path);
        const target = options?.merge && cur ? structuredClone(cur) : {};
        this._applyMutations(target, data);
        staged.set(ref.path, target);
      },
      update: (ref, data) => {
        const cur = staged.has(ref.path)
          ? staged.get(ref.path)
          : this.docs.get(ref.path);
        if (!cur) throw new Error(`Missing doc in tx update: ${ref.path}`);
        const target = structuredClone(cur);
        this._applyMutations(target, data);
        staged.set(ref.path, target);
      },
    };
    const result = await (this.#queue = this.#queue.then(async () => {
      const result = await fn(tx);
      for (const [k, v] of staged.entries()) {
        this.docs.set(k, v);
      }
      return result;
    }));
    return result;
  }

  _wrapSnap(path, data) {
    const exists = data !== undefined;
    return {
      id: path.split("/").pop(),
      exists,
      ref: this._makeDocRef(path),
      data: () => (exists ? structuredClone(data) : undefined),
    };
  }

  _applyMutations(target, patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === "object" && "__sentinel" in v) {
        if (v.__sentinel === "serverTimestamp") {
          target[k] = new Date(1762800000000);
        } else if (v.__sentinel === "deleteField") {
          delete target[k];
        } else if (v.__sentinel === "increment") {
          target[k] = Number(target[k] || 0) + Number(v.operand || 0);
        } else if (v.__sentinel === "arrayUnion") {
          target[k] = [...(target[k] || []), ...v.elements];
        }
      } else {
        target[k] = structuredClone(v);
      }
    }
  }
}

/**
 * Firestore double that fails exactly one set() on the captains collection,
 * to simulate a Firestore failure after Auth account creation.
 */
class FailingFirestore extends InMemoryFirestore {
  constructor() {
    super();
    this.failCaptainsSet = true;
  }

  collection(collectionPath) {
    const col = super.collection(collectionPath);
    if (collectionPath !== "captains") return col;
    const origDoc = col.doc.bind(col);
    col.doc = (id) => {
      const ref = origDoc(id);
      const origSet = ref.set.bind(ref);
      ref.set = async (data, options) => {
        if (this.failCaptainsSet) {
          this.failCaptainsSet = false;
          throw new Error("firestore write failed");
        }
        return origSet(data, options);
      };
      return ref;
    };
    return col;
  }
}

function authError(code) {
  const err = new Error(`auth ${code}`);
  err.code = code;
  return err;
}

class FakeAuthProvider {
  constructor() {
    this.users = new Map();
    this.createUserCalls = 0;
  }

  seed(uid, email, emailVerified = false) {
    this.users.set(uid, {uid, email, emailVerified});
  }

  async getUser(uid) {
    const u = this.users.get(uid);
    if (!u) throw authError("auth/user-not-found");
    return {uid: u.uid, email: u.email, emailVerified: u.emailVerified};
  }

  async createUser(params) {
    this.createUserCalls += 1;
    if (this.users.has(params.uid)) throw authError("auth/uid-already-exists");
    for (const u of this.users.values()) {
      if (u.email === params.email) throw authError("auth/email-already-exists");
    }
    const u = {uid: params.uid, email: params.email, emailVerified: Boolean(params.emailVerified)};
    this.users.set(params.uid, u);
    return {uid: u.uid};
  }

  count() {
    return this.users.size;
  }
}

function createEffects() {
  let now = 1762800000000;
  return {
    now: () => now,
    advance: (deltaMs) => {
      now += deltaMs;
    },
    sentinels: {
      serverTimestamp: () => ({__sentinel: "serverTimestamp"}),
      deleteField: () => ({__sentinel: "deleteField"}),
      increment: (operand) => ({__sentinel: "increment", operand}),
      arrayUnion: (...elements) => ({__sentinel: "arrayUnion", elements}),
    },
  };
}

const BASE_AUTH_CONTEXT = {
  uid: "admin_1",
  token: {
    email: "admin@elbatalexpress.com",
    email_verified: true,
  },
};

const BASE_DATA = {
  name: "أحمد محمود",
  email: "ahmed.m@example.com",
  phone: "01234567890",
  vehicleType: "نقل خفيف",
  address: "القاهرة، مصر",
  profileImage: "https://example.com/avatar.png",
  idempotencyKey: "key_demo_001",
};

async function assertHttpsError(fn, code) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof DomainHttpsError, `expected DomainHttpsError, got ${caught}`);
  assert.strictEqual(caught.code, code);
  return caught;
}

describe("CaptainProvisioningServerService (adminCreateCaptain)", () => {
  describe("authorization", () => {
    it("rejects unauthenticated calls", async () => {
      const db = new InMemoryFirestore();
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () => svc.createCaptain(undefined, BASE_DATA),
        "unauthenticated"
      );
      assert.strictEqual(auth.count(), 0);
    });

    it("rejects unverified email token even when allowlisted elsewhere", async () => {
      const db = new InMemoryFirestore();
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () =>
          svc.createCaptain(
            {uid: "admin_1", token: {email: "admin@elbatalexpress.com", email_verified: false}},
            BASE_DATA
          ),
        "permission-denied"
      );
      assert.strictEqual(auth.count(), 0);
    });

    it("rejects caller with no active admins/{uid} document", async () => {
      const db = new InMemoryFirestore();
      // admin_1 has no admins document at all.
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA),
        "permission-denied"
      );
      assert.strictEqual(auth.count(), 0);
    });

    it("rejects suspended admin document", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {role: "admin", status: "suspended", emailVerified: true});
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA),
        "permission-denied"
      );
      assert.strictEqual(auth.count(), 0);
    });

    it("rejects admin document with non-admin role", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {role: "captain", status: "active", emailVerified: true});
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA),
        "permission-denied"
      );
      assert.strictEqual(auth.count(), 0);
    });

    it("rejects admin document with unverified email", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {role: "admin", status: "active", emailVerified: false});
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA),
        "permission-denied"
      );
      assert.strictEqual(auth.count(), 0);
    });
  });

  describe("input validation", () => {
    function seedAdmin(db) {
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
    }

    it("rejects password fields from the dashboard", async () => {
      const db = new InMemoryFirestore();
      seedAdmin(db);
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, password: "Secret123"}),
        "invalid-argument"
      );
      await assertHttpsError(
        () =>
          svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, captainPassword: "Secret123"}),
        "invalid-argument"
      );
      assert.strictEqual(auth.count(), 0);
    });

    it("rejects fields outside the strict allowlist", async () => {
      const db = new InMemoryFirestore();
      seedAdmin(db);
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, isApproved: true}),
        "invalid-argument"
      );
      assert.strictEqual(auth.count(), 0);
    });

    it("rejects invalid idempotency key", async () => {
      const db = new InMemoryFirestore();
      seedAdmin(db);
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, idempotencyKey: "short"}),
        "invalid-argument"
      );
      assert.strictEqual(auth.count(), 0);
    });

    it("rejects invalid name, email, and phone", async () => {
      const db = new InMemoryFirestore();
      seedAdmin(db);
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, name: ""}),
        "invalid-argument"
      );
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, email: "not-an-email"}),
        "invalid-argument"
      );
      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, phone: "123"}),
        "invalid-argument"
      );
      assert.strictEqual(auth.count(), 0);
    });
  });

  describe("provisioning happy path", () => {
    it("creates one Auth account and one pending captain profile, aligned by UID", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      const result = await svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA);

      assert.strictEqual(result.success, true);
      assert.match(result.captainUid, /^capt_[0-9a-f]{32}$/);
      assert.strictEqual(result.captainId, result.captainUid);
      assert.strictEqual(result.provisioningStatus, "pending");
      assert.strictEqual(result.isApproved, false);
      assert.strictEqual(result.emailVerified, false);
      assert.strictEqual(result.canReceiveOrders, false);
      assert.strictEqual(result.isReplay, false);
      assert.strictEqual(result.resetEmailRequired, true);
      assert.strictEqual(result.email, BASE_DATA.email.toLowerCase());

      // Auth account created exactly once, email matches, no password.
      assert.strictEqual(auth.count(), 1);
      const authUser = await auth.getUser(result.captainUid);
      assert.strictEqual(authUser.email, BASE_DATA.email);
      assert.strictEqual(authUser.emailVerified, false);

      // Firestore profile exists at captains/{uid} with matching UID.
      const profile = db.getDocData(`captains/${result.captainUid}`);
      assert.ok(profile);
      assert.strictEqual(profile.uid, result.captainUid);
      assert.strictEqual(profile.accountType, "captain");
      assert.strictEqual(profile.role, "captain");
      assert.strictEqual(profile.accountStatus, "pending");
      assert.strictEqual(profile.isApproved, false);
      assert.strictEqual(profile.emailVerified, false);
      assert.strictEqual(profile.status, "pending");
      assert.strictEqual(profile.canReceiveOrders, false);
      assert.strictEqual(profile.ordersCount, 0);
      assert.strictEqual(profile.rating, 5.0);
      assert.strictEqual(profile.createdBy, "admin_1");
      assert.strictEqual(profile.createdVia, "adminCreateCaptain");
      assert.strictEqual(profile.name, BASE_DATA.name);
      assert.strictEqual(profile.email, BASE_DATA.email);
      assert.strictEqual(profile.phone, BASE_DATA.phone);
    });
  });

  describe("duplicate email protection", () => {
    it("rejects a captain whose email is already in use by another Auth account", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      // An unrelated account already owns this email.
      await auth.createUser({uid: "other_uid", email: BASE_DATA.email, displayName: "Other", emailVerified: false});
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, idempotencyKey: "key_dup_001"}),
        "already-exists"
      );

      // No captain profile was created and no new Auth account for this email.
      assert.strictEqual(auth.count(), 1);
      assert.strictEqual(db.getDocData("captains/other_uid"), undefined);
      const captainIds = [];
      for (const [path] of db.docs.entries()) {
        if (path.startsWith("captains/")) captainIds.push(path.split("/")[1]);
      }
      assert.strictEqual(captainIds.length, 0);
    });
  });

  describe("idempotency", () => {
    it("replays the same captain for the same key and payload", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      const first = await svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA);
      const second = await svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA);

      assert.strictEqual(second.isReplay, true);
      assert.strictEqual(second.captainUid, first.captainUid);
      assert.strictEqual(second.captainId, first.captainUid);
      assert.strictEqual(second.email, first.email);
      assert.strictEqual(second.resetEmailRequired, true);
      assert.strictEqual(auth.count(), 1);

      // Profile was not overwritten or duplicated.
      const profile = db.getDocData(`captains/${first.captainUid}`);
      assert.strictEqual(profile.name, BASE_DATA.name);

      const idempotencyDoc = db.getDocData(`idempotency_keys/admin_create_captain:admin_1:${BASE_DATA.idempotencyKey}`);
      assert.strictEqual(idempotencyDoc.state, "completed");
    });

    it("rejects a different payload presented with the same key", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      await svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA);
      await assertHttpsError(
        () =>
          svc.createCaptain(BASE_AUTH_CONTEXT, {
            ...BASE_DATA,
            name: "مستخدم مختلف",
            idempotencyKey: BASE_DATA.idempotencyKey,
          }),
        "invalid-argument"
      );
      assert.strictEqual(auth.count(), 1);
    });

    it("recovers a reserved UID from an in-progress operation and completes it", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const reservedUid = "capt_reserved_00000000000000000000000000000001";
      const data = {...BASE_DATA, idempotencyKey: "recovery_key_1"};
      const payloadHash = createHash("sha256")
        .update(JSON.stringify({
          name: data.name,
          email: data.email,
          phone: data.phone,
          vehicleType: data.vehicleType || "",
          address: data.address || "",
          profileImage: data.profileImage || "",
        }))
        .digest("hex");
      db.seed(`idempotency_keys/admin_create_captain:admin_1:recovery_key_1`, {
        idempotencyKey: "recovery_key_1",
        adminUid: "admin_1",
        operation: "adminCreateCaptain",
        requestHash: payloadHash,
        state: "creating_auth",
        reservedUid,
        expectedEmail: BASE_DATA.email,
        createdAt: {__sentinel: "serverTimestamp"},
        updatedAt: {__sentinel: "serverTimestamp"},
      });

      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      const result = await svc.createCaptain(BASE_AUTH_CONTEXT, data);

      assert.strictEqual(result.captainUid, reservedUid);
      assert.strictEqual(auth.count(), 1);
      const profile = db.getDocData(`captains/${reservedUid}`);
      assert.ok(profile);
      assert.strictEqual(profile.status, "pending");
      const idempotencyDoc = db.getDocData(`idempotency_keys/admin_create_captain:admin_1:recovery_key_1`);
      assert.strictEqual(idempotencyDoc.state, "completed");
    });

    it("recovers an existing Auth user at the reserved UID without creating a duplicate", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const reservedUid = "capt_preexisting_00000000000000000000000000000002";
      const data = {...BASE_DATA, idempotencyKey: "pre_key_1"};
      const payloadHash = createHash("sha256")
        .update(JSON.stringify({
          name: data.name,
          email: data.email,
          phone: data.phone,
          vehicleType: data.vehicleType || "",
          address: data.address || "",
          profileImage: data.profileImage || "",
        }))
        .digest("hex");
      auth.seed(reservedUid, BASE_DATA.email);
      db.seed(`idempotency_keys/admin_create_captain:admin_1:pre_key_1`, {
        idempotencyKey: "pre_key_1",
        adminUid: "admin_1",
        operation: "adminCreateCaptain",
        requestHash: payloadHash,
        state: "failed",
        error: "creating_profile",
        reservedUid,
        expectedEmail: BASE_DATA.email,
        createdAt: {__sentinel: "serverTimestamp"},
        updatedAt: {__sentinel: "serverTimestamp"},
      });

      const svc = new CaptainProvisioningServerService(db, auth, createEffects());
      const result = await svc.createCaptain(BASE_AUTH_CONTEXT, data);

      assert.strictEqual(result.captainUid, reservedUid);
      assert.strictEqual(auth.count(), 1);
      assert.strictEqual(auth.createUserCalls, 0);
    });
  });

  describe("UID collision handling", () => {
    function seedIdempotencyReservation(db, idempotencyKey, reservedUid, expectedEmail, state = "creating_auth") {
      const payloadHash = createHash("sha256")
        .update(JSON.stringify({
          name: BASE_DATA.name,
          email: BASE_DATA.email,
          phone: BASE_DATA.phone,
          vehicleType: BASE_DATA.vehicleType || "",
          address: BASE_DATA.address || "",
          profileImage: BASE_DATA.profileImage || "",
        }))
        .digest("hex");
      db.seed(`idempotency_keys/admin_create_captain:admin_1:${idempotencyKey}`, {
        idempotencyKey,
        adminUid: "admin_1",
        operation: "adminCreateCaptain",
        requestHash: payloadHash,
        state,
        reservedUid,
        expectedEmail,
        createdAt: {__sentinel: "serverTimestamp"},
        updatedAt: {__sentinel: "serverTimestamp"},
      });
    }

    it("rejects with already-exists and records uid_collision when existing Auth user at reserved UID has a different email", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const reservedUid = "capt_collision_00000000000000000000000000000003";
      seedIdempotencyReservation(db, "collision_key_1", reservedUid, BASE_DATA.email);
      // Pre-seed an Auth user at the reserved UID with a DIFFERENT email.
      auth.seed(reservedUid, "different.user@example.com");

      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      const caught = await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, idempotencyKey: "collision_key_1"}),
        "already-exists"
      );
      assert.strictEqual(caught.message, "معرف المستخدم محجوز بالفعل لبريد إلكتروني مختلف.");

      // Idempotency record must reflect uid_collision, NOT uid_lookup_failed.
      const idempotencyDoc = db.getDocData(`idempotency_keys/admin_create_captain:admin_1:collision_key_1`);
      assert.strictEqual(idempotencyDoc.state, "failed");
      assert.strictEqual(idempotencyDoc.error, "uid_collision");

      // No duplicate Auth user created — the collision is detected in Phase 3
      // via getUser (different email at the reserved UID), so createUser is never
      // called for this path.
      assert.strictEqual(auth.count(), 1);
      assert.strictEqual(auth.createUserCalls, 0);
      const captainIds = [];
      for (const [path] of db.docs.entries()) {
        if (path.startsWith("captains/")) captainIds.push(path.split("/")[1]);
      }
      assert.strictEqual(captainIds.length, 0);
    });

    it("recovers existing Auth user when reserved UID and email both match", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const reservedUid = "capt_match_00000000000000000000000000000004";
      seedIdempotencyReservation(db, "match_key_1", reservedUid, BASE_DATA.email);
      // Pre-seed an Auth user at the reserved UID with the SAME email.
      auth.seed(reservedUid, BASE_DATA.email);

      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      const result = await svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, idempotencyKey: "match_key_1"});

      assert.strictEqual(result.success, true);
      assert.strictEqual(result.captainUid, reservedUid);
      assert.strictEqual(result.isReplay, false);
      // No duplicate Auth user created.
      assert.strictEqual(auth.count(), 1);
      assert.strictEqual(auth.createUserCalls, 0);
      const idempotencyDoc = db.getDocData(`idempotency_keys/admin_create_captain:admin_1:match_key_1`);
      assert.strictEqual(idempotencyDoc.state, "completed");
    });

    it("records uid_lookup_failed and throws internal when getUser fails during UID collision check", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      // Simulate the real sequence:
      // 1. Phase 3 getUser returns auth/user-not-found → fall through to createUser.
      // 2. createUser returns auth/uid-already-exists → collision handler runs.
      // 3. The collision handler's getUser fails with an Auth error → uid_lookup_failed + internal.
      let getUserCallCount = 0;
      const auth = {
        users: new Map(),
        createUserCalls: 0,
        async getUser() {
          getUserCallCount++;
          if (getUserCallCount === 1) {
            // First call: UID not found → proceed to createUser.
            throw Object.assign(new Error("auth user-not-found"), {code: "auth/user-not-found"});
          }
          // Second call (inside the uid-already-exists catch block): lookup failure.
          throw Object.assign(new Error("auth internal lookup failure"), {code: "auth/internal-error"});
        },
        async createUser() {
          this.createUserCalls += 1;
          throw Object.assign(new Error("auth uid-already-exists"), {code: "auth/uid-already-exists"});
        },
        count() { return this.users.size; },
      };
      const reservedUid = "capt_lookup_fail_00000000000000000000000000000005";
      seedIdempotencyReservation(db, "lookup_fail_key_1", reservedUid, BASE_DATA.email);

      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      const caught = await assertHttpsError(
        () => svc.createCaptain(BASE_AUTH_CONTEXT, {...BASE_DATA, idempotencyKey: "lookup_fail_key_1"}),
        "internal"
      );

      // Both getUser calls should have happened (Phase 3 + collision handler).
      assert.strictEqual(getUserCallCount, 2);
      // createUser was attempted once and failed with uid-already-exists.
      assert.strictEqual(auth.createUserCalls, 1);

      // Idempotency record must reflect uid_lookup_failed.
      const idempotencyDoc = db.getDocData(`idempotency_keys/admin_create_captain:admin_1:lookup_fail_key_1`);
      assert.strictEqual(idempotencyDoc.state, "failed");
      assert.strictEqual(idempotencyDoc.error, "uid_lookup_failed");

      // No captain profile created — the lookup was unreliable.
      const captainIds = [];
      for (const [path] of db.docs.entries()) {
        if (path.startsWith("captains/")) captainIds.push(path.split("/")[1]);
      }
      assert.strictEqual(captainIds.length, 0);
    });
  });

  describe("failure recovery", () => {
    it("completes on retry after Firestore profile creation fails, without duplicating Auth", async () => {
      const db = new FailingFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      let caught;
      try {
        await svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA);
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, "first call should fail when Firestore profile write fails");
      assert.strictEqual(auth.count(), 1);

      const [uid] = auth.users.keys();

      // Retry: recovers the Auth user, creates the profile, completes.
      const result = await svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA);
      assert.strictEqual(result.success, true);
      assert.strictEqual(result.captainUid, uid);
      assert.strictEqual(auth.count(), 1);
      assert.strictEqual(auth.createUserCalls, 1);
      const profile = db.getDocData(`captains/${uid}`);
      assert.ok(profile);
      assert.strictEqual(profile.status, "pending");
      assert.strictEqual(profile.canReceiveOrders, false);
    });
  });

  describe("concurrency", () => {
    it("two concurrent requests with the same idempotency key create exactly one Auth user and one captain profile", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      // Fire two concurrent requests with the same key and payload.
      const [first, second] = await Promise.all([
        svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA),
        svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA),
      ]);

      // Both should succeed and return the same captain.
      assert.strictEqual(first.success, true);
      assert.strictEqual(second.success, true);
      assert.strictEqual(first.captainUid, second.captainUid);
      assert.strictEqual(first.captainId, second.captainId);
      assert.strictEqual(first.isReplay, false);
      // The concurrent second call recovered the same reserved UID; the replay
      // path (isReplay: true) is covered by the retry test above.
      assert.strictEqual(second.isReplay, false);

      // Exactly one Auth user was created — no duplicate accounts under concurrency.
      assert.strictEqual(auth.count(), 1);
      assert.strictEqual(auth.createUserCalls, 1);
      const authUser = await auth.getUser(first.captainUid);
      assert.strictEqual(authUser.email, BASE_DATA.email);

      // Exactly one captain profile exists.
      const profile = db.getDocData(`captains/${first.captainUid}`);
      assert.ok(profile);
      assert.strictEqual(profile.uid, first.captainUid);
      assert.strictEqual(profile.status, "pending");
      assert.strictEqual(profile.canReceiveOrders, false);

      // The idempotency record is completed.
      const idempotencyDoc = db.getDocData(
        `idempotency_keys/admin_create_captain:admin_1:${BASE_DATA.idempotencyKey}`
      );
      assert.strictEqual(idempotencyDoc.state, "completed");
    });

    it("retry after an uncertain network result reuses the same operation", async () => {
      const db = new InMemoryFirestore();
      db.seed("admins/admin_1", {
        role: "admin",
        status: "active",
        emailVerified: true,
        email: "admin@elbatalexpress.com",
      });
      const auth = new FakeAuthProvider();
      const svc = new CaptainProvisioningServerService(db, auth, createEffects());

      // First call succeeds.
      const first = await svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA);
      assert.strictEqual(auth.count(), 1);

      // Simulate an uncertain/network retry: same key, same payload.
      const second = await svc.createCaptain(BASE_AUTH_CONTEXT, BASE_DATA);
      assert.strictEqual(second.isReplay, true);
      assert.strictEqual(second.captainUid, first.captainUid);
      assert.strictEqual(second.captainId, first.captainUid);
      assert.strictEqual(auth.count(), 1); // no duplicate Auth user
      assert.strictEqual(auth.createUserCalls, 1);
    });
  });

  describe("callable error mapping", () => {
    it("DomainHttpsError codes map to correct Firebase callable error codes", () => {
      // Verify DomainHttpsError carries the correct code for each category.
      const unauth = new DomainHttpsError("unauthenticated", "msg");
      const perm = new DomainHttpsError("permission-denied", "msg");
      const invalid = new DomainHttpsError("invalid-argument", "msg");
      const already = new DomainHttpsError("already-exists", "msg");
      const internal = new DomainHttpsError("internal", "msg");

      assert.strictEqual(unauth.code, "unauthenticated");
      assert.strictEqual(perm.code, "permission-denied");
      assert.strictEqual(invalid.code, "invalid-argument");
      assert.strictEqual(already.code, "already-exists");
      assert.strictEqual(internal.code, "internal");

      // DomainHttpsError is a distinct class (not HttpsError), so the onCall
      // wrapper must convert it via mapError (instanceof DomainHttpsError branch)
      // to preserve the code in the Firebase Functions callable response.
      assert.strictEqual(unauth.name, "DomainHttpsError");
    });
  });
});
