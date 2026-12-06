/**
 * The connection's fields as the session reads them (`readEndpoint`): the legacy provider's `validate()` sentences for
 * the two required fields, the native protocol's port where the connection names none, and a field holding a value of
 * the wrong type refused by its name rather than handed to the driver.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readEndpoint } from "../../src/connection";
import { DatabaseConfigError } from "../../src/errors";

const FIELDS = { host: "cassandra.test", localDataCenter: "datacenter1" } as const;

describe("readEndpoint", () => {
  test("a host is required, in the legacy provider's words", () => {
    for (const host of [undefined, ""]) {
      const fields = host === undefined ? { localDataCenter: "datacenter1" } : { ...FIELDS, host };
      expect(() => readEndpoint(fields)).toThrow(DatabaseConfigError);
      expect(() => readEndpoint(fields)).toThrow("Apache Cassandra requires a host");
    }
  });

  test("the local data centre is required, because the driver refuses to connect without one", () => {
    for (const localDataCenter of [undefined, ""]) {
      const fields = localDataCenter === undefined ? { host: "cassandra.test" } : { ...FIELDS, localDataCenter };
      expect(() => readEndpoint(fields)).toThrow(
        "Apache Cassandra requires a local data centre (localDataCenter): the driver refuses to connect without one. A stock single-node install reports datacenter1.",
      );
    }
  });

  test("the port is the native protocol's where the connection names none", () => {
    expect(readEndpoint(FIELDS).port).toBe(9042);
    expect(readEndpoint({ ...FIELDS, port: 19042 }).port).toBe(19042);
  });

  test("the keyspace and the credential are carried where the connection sets them, and absent where it does not", () => {
    const password = randomUUID();

    expect(readEndpoint({ ...FIELDS, database: "probe", user: "agent_ro", password })).toEqual({
      host: "cassandra.test",
      port: 9042,
      database: "probe",
      user: "agent_ro",
      password,
      localDataCenter: "datacenter1",
    });
    expect(readEndpoint(FIELDS)).toEqual({ host: "cassandra.test", port: 9042, localDataCenter: "datacenter1" });
  });

  test("a field holding a value of the wrong type is refused by its name", () => {
    expect(() => readEndpoint({ ...FIELDS, port: "9042" })).toThrow(
      "The Apache Cassandra connection's port is not a number",
    );
    expect(() => readEndpoint({ ...FIELDS, database: 1 })).toThrow(
      "The Apache Cassandra connection's database is not text",
    );
    expect(() => readEndpoint({ ...FIELDS, localDataCenter: true })).toThrow(
      "The Apache Cassandra connection's localDataCenter is not text",
    );
  });
});
