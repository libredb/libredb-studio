import { beforeEach, describe, expect, test } from "bun:test";
import { createBoundedSessionRecordStore, type SessionRecordStoreLimits } from "@/lib/session-record-store";

interface TestRecord {
  userId: string;
  expiresAtMs: number;
  value: string;
}

interface TestSessionKey {
  readonly userId: string;
}

const OPENSHIFT_STORE_KEY = Symbol.for("libredb-studio.tests.session-record-store.openshift");
const OIDC_STORE_KEY = Symbol.for("libredb-studio.tests.session-record-store.oidc");
const LIMITS_STORE_KEY = Symbol.for("libredb-studio.tests.session-record-store.limits");

function makeStore(key: symbol, limits: SessionRecordStoreLimits = {}) {
  return createBoundedSessionRecordStore<TestRecord, TestSessionKey>({
    key,
    maxRecords: limits.maxRecords ?? 8,
    maxRecordsPerUser: limits.maxRecordsPerUser ?? 2,
    userId: (record) => record.userId,
    expiresAtMs: (record) => record.expiresAtMs,
    isBound: (record, session) => record.userId === session.userId,
  });
}

/** A record of `userId` that expires at `expiresAtMs`, named `value`. */
function recordOf(userId: string, value: string, expiresAtMs = 10_000): TestRecord {
  return { userId, expiresAtMs, value };
}

beforeEach(() => {
  makeStore(OPENSHIFT_STORE_KEY).reset();
  makeStore(OIDC_STORE_KEY).reset();
});

describe("bounded session record stores", () => {
  test("instances for one mode share records while different modes stay isolated", () => {
    const writer = makeStore(OPENSHIFT_STORE_KEY);
    const reader = makeStore(OPENSHIFT_STORE_KEY);
    const oidcStore = makeStore(OIDC_STORE_KEY);
    const record = { userId: "user-1", expiresAtMs: 10_000, value: "record" };

    writer.store("session-1", record, 1_000);

    expect(reader.get("session-1", { userId: "user-1" }, 2_000)).toEqual(record);
    expect(reader.get("session-1", { userId: "user-2" }, 2_000)).toBeNull();
    expect(reader.get("session-1", { userId: "user-1" }, 2_000)).toEqual(record);
    expect(oidcStore.get("session-1", { userId: "user-1" }, 2_000)).toBeNull();
  });

  test("stores a snapshot of the record", () => {
    const store = makeStore(OPENSHIFT_STORE_KEY);
    const record = { userId: "user-1", expiresAtMs: 10_000, value: "original" };

    store.store("session-1", record, 1_000);
    record.userId = "user-2";
    record.value = "changed";

    expect(store.get("session-1", { userId: "user-1" }, 2_000)).toEqual({
      userId: "user-1",
      expiresAtMs: 10_000,
      value: "original",
    });
    expect(store.get("session-1", { userId: "user-2" }, 2_000)).toBeNull();
  });

  test("answers a copy, so a caller that changes it changes no stored record", () => {
    const store = makeStore(OPENSHIFT_STORE_KEY);
    store.store("session-1", recordOf("user-1", "original"), 1_000);

    const answered = store.get("session-1", { userId: "user-1" }, 2_000);
    if (answered === null) throw new Error("the stored record was not answered");
    answered.value = "changed";
    answered.userId = "user-2";

    expect(store.get("session-1", { userId: "user-1" }, 2_000)).toEqual(recordOf("user-1", "original"));
  });

  test("a record is answered until it expires, and an expired one is deleted on read", () => {
    const store = makeStore(OPENSHIFT_STORE_KEY);
    store.store("session-1", recordOf("user-1", "record", 5_000), 1_000);

    expect(store.get("session-1", { userId: "user-1" }, 4_999)).toEqual(recordOf("user-1", "record", 5_000));
    expect(store.get("session-1", { userId: "user-1" }, 5_000)).toBeNull();
    // Deleted, not only withheld: a read at an earlier time no longer finds it.
    expect(store.get("session-1", { userId: "user-1" }, 1_000)).toBeNull();
  });

  test("a full store drops an expired record before the oldest one", () => {
    const store = makeStore(OPENSHIFT_STORE_KEY);
    store.reset({ maxRecords: 2, maxRecordsPerUser: 2 });
    store.store("oldest", recordOf("user-1", "oldest", 10_000), 1_000);
    store.store("expiring", recordOf("user-2", "expiring", 2_000), 1_000);

    store.store("newest", recordOf("user-3", "newest", 10_000), 3_000);

    expect(store.get("oldest", { userId: "user-1" }, 3_000)).toEqual(recordOf("user-1", "oldest", 10_000));
    expect(store.get("newest", { userId: "user-3" }, 3_000)).toEqual(recordOf("user-3", "newest", 10_000));
    expect(store.get("expiring", { userId: "user-2" }, 1_500)).toBeNull();
  });

  test("a full store with no expired record drops the oldest written", () => {
    const store = makeStore(OPENSHIFT_STORE_KEY);
    store.reset({ maxRecords: 2, maxRecordsPerUser: 2 });
    store.store("first", recordOf("user-1", "first"), 1_000);
    store.store("second", recordOf("user-2", "second"), 1_000);

    store.store("third", recordOf("user-3", "third"), 1_000);

    expect(store.get("first", { userId: "user-1" }, 1_000)).toBeNull();
    expect(store.get("second", { userId: "user-2" }, 1_000)).toEqual(recordOf("user-2", "second"));
    expect(store.get("third", { userId: "user-3" }, 1_000)).toEqual(recordOf("user-3", "third"));
  });

  test("a user at their limit loses their oldest record, and no other user's", () => {
    const store = makeStore(OPENSHIFT_STORE_KEY);
    store.store("a-1", recordOf("user-a", "a-1"), 1_000);
    store.store("b-1", recordOf("user-b", "b-1"), 1_000);
    store.store("a-2", recordOf("user-a", "a-2"), 1_000);

    store.store("a-3", recordOf("user-a", "a-3"), 1_000);

    expect(store.get("a-1", { userId: "user-a" }, 1_000)).toBeNull();
    expect(store.get("a-2", { userId: "user-a" }, 1_000)).toEqual(recordOf("user-a", "a-2"));
    expect(store.get("a-3", { userId: "user-a" }, 1_000)).toEqual(recordOf("user-a", "a-3"));
    expect(store.get("b-1", { userId: "user-b" }, 1_000)).toEqual(recordOf("user-b", "b-1"));
  });

  test("storing under a handle again replaces its record without counting it twice", () => {
    const store = makeStore(OPENSHIFT_STORE_KEY);
    store.reset({ maxRecords: 2, maxRecordsPerUser: 2 });
    store.store("kept", recordOf("user-1", "kept"), 1_000);
    store.store("rewritten", recordOf("user-2", "before"), 1_000);

    store.store("rewritten", recordOf("user-2", "after"), 1_000);

    expect(store.get("kept", { userId: "user-1" }, 1_000)).toEqual(recordOf("user-1", "kept"));
    expect(store.get("rewritten", { userId: "user-2" }, 1_000)).toEqual(recordOf("user-2", "after"));
  });

  test("delete answers whether a record existed", () => {
    const store = makeStore(OPENSHIFT_STORE_KEY);
    store.store("session-1", recordOf("user-1", "record"), 1_000);

    expect(store.delete("session-1")).toBe(true);
    expect(store.get("session-1", { userId: "user-1" }, 1_000)).toBeNull();
    expect(store.delete("session-1")).toBe(false);
  });

  test("reset forgets every record, sets the limits it is given, and restores the created ones without", () => {
    const store = makeStore(OPENSHIFT_STORE_KEY, { maxRecords: 8, maxRecordsPerUser: 8 });
    store.store("before-reset", recordOf("user-1", "before-reset"), 1_000);

    store.reset({ maxRecords: 1 });
    expect(store.get("before-reset", { userId: "user-1" }, 1_000)).toBeNull();
    store.store("first", recordOf("user-1", "first"), 1_000);
    store.store("second", recordOf("user-2", "second"), 1_000);
    expect(store.get("first", { userId: "user-1" }, 1_000)).toBeNull();

    store.reset();
    store.store("first", recordOf("user-1", "first"), 1_000);
    store.store("second", recordOf("user-2", "second"), 1_000);
    expect(store.get("first", { userId: "user-1" }, 1_000)).toEqual(recordOf("user-1", "first"));
    expect(store.get("second", { userId: "user-2" }, 1_000)).toEqual(recordOf("user-2", "second"));
  });

  describe("limits", () => {
    const refused = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];

    test.each(refused)("a store is not created with %p records in all or per user", (limit) => {
      expect(() => makeStore(LIMITS_STORE_KEY, { maxRecords: limit })).toThrow(RangeError);
      expect(() => makeStore(LIMITS_STORE_KEY, { maxRecordsPerUser: limit })).toThrow(RangeError);
    });

    test.each(refused)("reset refuses %p records in all or per user and keeps the limits it had", (limit) => {
      const store = makeStore(OPENSHIFT_STORE_KEY);
      store.reset({ maxRecords: 1, maxRecordsPerUser: 1 });

      expect(() => store.reset({ maxRecords: limit })).toThrow(RangeError);
      expect(() => store.reset({ maxRecordsPerUser: limit })).toThrow(RangeError);

      store.store("first", recordOf("user-1", "first"), 1_000);
      store.store("second", recordOf("user-2", "second"), 1_000);
      expect(store.get("first", { userId: "user-1" }, 1_000)).toBeNull();
      expect(store.get("second", { userId: "user-2" }, 1_000)).toEqual(recordOf("user-2", "second"));
    });

    test("the refusal names the limit and the value", () => {
      expect(() => makeStore(LIMITS_STORE_KEY, { maxRecords: 0 })).toThrow(
        "maxRecords must be a whole number of at least 1, not 0.",
      );
      expect(() => makeStore(LIMITS_STORE_KEY, { maxRecordsPerUser: 1.5 })).toThrow(
        "maxRecordsPerUser must be a whole number of at least 1, not 1.5.",
      );
    });
  });
});
