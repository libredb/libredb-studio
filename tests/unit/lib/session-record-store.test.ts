import { beforeEach, describe, expect, test } from "bun:test";
import { createBoundedSessionRecordStore } from "@/lib/session-record-store";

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

function makeStore(key: symbol) {
  return createBoundedSessionRecordStore<TestRecord, TestSessionKey>({
    key,
    maxRecords: 8,
    maxRecordsPerUser: 2,
    userId: (record) => record.userId,
    expiresAtMs: (record) => record.expiresAtMs,
    isBound: (record, session) => record.userId === session.userId,
  });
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
});
