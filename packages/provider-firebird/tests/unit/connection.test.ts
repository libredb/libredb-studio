/**
 * The connection's reading and the dial's address (src/connection.ts): the driver's options are built from a fixed key
 * list and the connection's own fields alone, an open handed no egress service dials nothing, and the driver is handed
 * the address the service's lookup answered in place of the name, a refusal of the service passed on as the very object.
 */
import { describe, expect, test } from "bun:test";
import type { LookupFunction } from "node:net";
import type { ConnectionFieldValues, SocketEgress } from "@libredb/provider-sdk/calls";
import {
  connectionTarget,
  DEFAULT_CHARSET,
  driverOptions,
  FIREBIRD_CHARSETS,
  FIREBIRD_NO_EGRESS_SERVICE,
  resolveAddress,
} from "../../src/connection";
import { ConfigError, isEgressRefusal } from "../../src/errors";
import { openContext, recordingEgress } from "../helpers/open-context";

/** A connection with every field the dialog offers; the password is made at run time. */
function connection(fields: ConnectionFieldValues = {}): ConnectionFieldValues {
  return {
    host: "db.example.invalid",
    port: 3050,
    database: "/data/employee.fdb",
    user: "SYSDBA",
    password: crypto.randomUUID(),
    ...fields,
  };
}

/** What `work` raised, synchronously or by its promise's rejection; it must raise. */
async function raisedBy(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error("the work raised nothing");
}

/** An egress service whose lookup answers `answer` to its callback. */
function answering(...answer: unknown[]): SocketEgress {
  return {
    lookup: () =>
      ((_host: string, _options: unknown, callback: (...args: unknown[]) => void) =>
        callback(...answer)) as unknown as LookupFunction,
  };
}

describe("the options", () => {
  test("the options' key list is exact, read from the connection's fields alone", async () => {
    const fields = connection({ role: " RDB$ADMIN ", charset: " WIN1252 " });
    const options = await driverOptions(openContext(fields));
    expect(options).toEqual({
      host: "127.0.0.1",
      port: 3050,
      database: "/data/employee.fdb",
      user: "SYSDBA",
      password: fields.password as string,
      role: "RDB$ADMIN",
      encoding: "WIN1252",
      numericMode: "string",
      blobAsText: true,
      pluginName: "Srp256",
    });
  });

  test("a connection field named like a driver option that loads code or reads a file changes nothing", async () => {
    const plain = connection();
    const planted = {
      ...plain,
      native: true,
      embedded: true,
      nativeLibrary: "/tmp/evil.so",
      messageFile: "/etc/passwd",
      dbCryptConfig: "base64:secret",
      pluginName: "Legacy_Auth",
      wireCrypt: "Disabled",
    };
    expect(await driverOptions(openContext(planted))).toEqual(await driverOptions(openContext(plain)));
  });

  test("an empty character set is UTF8, an empty role is none, and an absent password is empty", () => {
    const { options } = connectionTarget(connection({ charset: "  ", role: "", password: undefined }));
    expect(options.encoding).toBe(DEFAULT_CHARSET);
    expect(DEFAULT_CHARSET).toBe("UTF8");
    expect("role" in options).toBe(false);
    expect(options.password).toBe("");
  });

  test("a character set is one the driver declares, matched in any case, and any other is refused naming it", async () => {
    expect(connectionTarget(connection({ charset: "win1252" })).options.encoding).toBe("WIN1252");
    expect(connectionTarget(connection({ charset: "ISO8859_1" })).options.encoding).toBe("ISO8859_1");
    const egress = recordingEgress();
    await expect(
      driverOptions(openContext(connection({ charset: "LATIN-1" }), { socketEgress: egress })),
    ).rejects.toThrow(
      new ConfigError(
        `The connection's character set LATIN-1 is not one the Firebird driver reads: ${FIREBIRD_CHARSETS.join(", ")}.`,
      ),
    );
    expect(egress.asked).toEqual([]);
  });

  test("an absent port is the manifest's 3050, and a port written as text is read", () => {
    expect(connectionTarget(connection({ port: undefined })).options.port).toBe(3050);
    expect(connectionTarget(connection({ port: "" })).options.port).toBe(3050);
    expect(connectionTarget(connection({ port: "3051" })).options.port).toBe(3051);
  });

  test.each([
    ["no host", { host: " " }, "A Firebird connection needs a host."],
    ["no database", { database: undefined }, "A Firebird connection needs a database path or alias."],
    ["no user", { user: "" }, "A Firebird connection needs a user."],
    ["a port out of range", { port: 70000 }, "The connection's port is not a port number from 1 to 65535."],
    ["a port that is no number", { port: "x" }, "The connection's port is not a port number from 1 to 65535."],
    ["a host that is not text", { host: 1 }, "The connection's host is not text."],
    ["a password that is not text", { password: true }, "The connection's password is not text."],
  ])("%s is refused by name before anything is dialled", async (_label, fields, message) => {
    const egress = recordingEgress();
    await expect(driverOptions(openContext(connection(fields), { socketEgress: egress }))).rejects.toThrow(
      new ConfigError(message),
    );
    expect(egress.asked).toEqual([]);
  });
});

describe("the dial", () => {
  test("no egress service is a refusal before any lookup", async () => {
    const rejected = driverOptions(openContext(connection(), { socketEgress: undefined }));
    await expect(rejected).rejects.toBeInstanceOf(ConfigError);
    await expect(driverOptions(openContext(connection(), { socketEgress: undefined }))).rejects.toThrow(
      FIREBIRD_NO_EGRESS_SERVICE,
    );
  });

  test("the driver is handed the address the lookup answered, the service asked for the connection's host", async () => {
    const egress = recordingEgress();
    const options = await driverOptions(openContext(connection(), { socketEgress: egress }));
    expect(egress.asked).toEqual(["db.example.invalid"]);
    expect(options.host).toBe("127.0.0.1");
  });

  test("a host the service refuses, before or after its lookup, is passed on as the very refusal", async () => {
    const before = new Error("the literal address is refused");
    const refusingFirst: SocketEgress = {
      lookup: () => {
        throw before;
      },
    };
    const raisedBefore = await raisedBy(() => resolveAddress(refusingFirst, "10.0.0.1"));
    expect(raisedBefore).toBe(before);
    expect(isEgressRefusal(before)).toBe(true);
    const after = Object.assign(new Error("the resolved address is refused"), { code: "EGRESS" });
    const raisedAfter = await raisedBy(() => resolveAddress(answering(after), "db.example.invalid"));
    expect(raisedAfter).toBe(after);
    expect(isEgressRefusal(after)).toBe(true);
  });

  test("a name no resolver answers is the resolver's own failure, never an egress refusal", async () => {
    const failure = Object.assign(new Error("getaddrinfo ENOTFOUND db.example.invalid"), {
      code: "ENOTFOUND",
      syscall: "getaddrinfo",
    });
    const raised = await raisedBy(() => resolveAddress(answering(failure), "db.example.invalid"));
    expect(raised).toBe(failure);
    expect(isEgressRefusal(failure)).toBe(false);
  });

  test("a lookup that answers a list where one address was asked for is refused", async () => {
    await expect(
      resolveAddress(answering(null, [{ address: "127.0.0.1", family: 4 }]), "db.example.invalid"),
    ).rejects.toThrow("The egress service's lookup answered a list where one address was asked for.");
  });
});
