/**
 * OPC UA's legacy provider build (`OPCUA_LEGACY_PROVIDER` in src/lib/db/providers/industrial/opcua/index.ts), the one
 * build that reads the host the legacy adapter's open hands every build: core decides the PKI root, the build asks
 * for it once, when it constructs the provider, and the client library is loaded by the first connect, never by a build.
 *
 * The library module is replaced by a factory that records its evaluation and answers a plain object; it never reaches
 * the real module, so no library loads in this process.
 */
import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { tmpdir } from "node:os";

const evaluations: string[] = [];
mock.module("@/lib/db/providers/industrial/opcua/library", () => {
  evaluations.push("library");
  return { openLibrarySession: () => ({}) };
});

const { OPCUA_LEGACY_PROVIDER, OpcuaProvider } = await import("@/lib/db/providers/industrial/opcua/index");
const { DatabaseConfigError } = await import("@/lib/db/errors");
type DatabaseConnection = import("@/lib/types").DatabaseConnection;
type DatabaseType = import("@/lib/types").DatabaseType;

function connection(): DatabaseConnection {
  return { id: "o", name: "o", type: "opcua", host: "opc.tcp://127.0.0.1:54840/" } as never;
}

describe("OPC UA's legacy provider build", () => {
  test("OPC UA's build constructs an OpcuaProvider with the PKI root its host decides at the build, and loads the client library at no build", () => {
    const root = path.join(tmpdir(), randomUUID());
    const asked: DatabaseType[] = [];
    const host = Object.freeze({
      opcuaPkiRoot: (type: DatabaseType) => {
        asked.push(type);
        return root;
      },
    });

    const provider = OPCUA_LEGACY_PROVIDER(connection(), {}, {}, host);
    expect(provider).toBeInstanceOf(OpcuaProvider);
    expect(asked).toEqual(["opcua"]);
    expect(evaluations).toEqual([]);

    // A root the host refuses refuses the build with the host's own error, before any provider exists.
    const refusal = new DatabaseConfigError(`refused ${randomUUID()}`, "opcua");
    const refusing = Object.freeze({
      opcuaPkiRoot: (): string => {
        throw refusal;
      },
    });
    expect(() => OPCUA_LEGACY_PROVIDER(connection(), {}, {}, refusing)).toThrow(refusal);
    expect(evaluations).toEqual([]);
  });
});
