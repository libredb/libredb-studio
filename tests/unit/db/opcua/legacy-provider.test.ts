/**
 * OPC UA's legacy provider build (`OPCUA_LEGACY_PROVIDER` in src/lib/db/providers/industrial/opcua/index.ts), the one
 * build that reads the host the legacy adapter's open hands every build: core resolves the root of the state directory
 * the engine's facets row declares, the build hands it to the provider as its PKI root, and the client library is loaded
 * by the first connect, never by a build.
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
const { OPCUA_ENGINE_FACETS } = await import("@/lib/db/providers/industrial/opcua/engine-facets");
type DatabaseConnection = import("@/lib/types").DatabaseConnection;

function connection(): DatabaseConnection {
  return { id: "o", name: "o", type: "opcua", host: "opc.tcp://127.0.0.1:54840/" } as never;
}

describe("OPC UA's legacy provider build", () => {
  test("OPC UA's build constructs an OpcuaProvider with the state directory its host hands it, and loads the client library at no build", () => {
    const root = path.join(tmpdir(), randomUUID());
    const provider = OPCUA_LEGACY_PROVIDER(connection(), {}, {}, Object.freeze({ stateDirectory: root }));
    expect(provider).toBeInstanceOf(OpcuaProvider);
    expect((provider as unknown as { pkiRoot?: string }).pkiRoot).toBe(root);
    expect(evaluations).toEqual([]);

    // A host with no state directory builds a provider with no PKI root, whose session `openReadOnlySession` refuses
    // with OPCUA_PKI_ROOT_MISSING before the library is asked for anything (held in tests/unit/db/opcua/session.test.ts).
    const rootless = OPCUA_LEGACY_PROVIDER(connection(), {}, {}, Object.freeze({ stateDirectory: undefined }));
    expect(rootless).toBeInstanceOf(OpcuaProvider);
    expect((rootless as unknown as { pkiRoot?: string }).pkiRoot).toBeUndefined();
    expect(evaluations).toEqual([]);
  });

  test("OPC UA's row declares the directory and the variable the base resolved its root from", () => {
    expect(OPCUA_ENGINE_FACETS.stateDirectory).toEqual({ name: "opcua-pki", environment: "LIBREDB_OPCUA_PKI_ROOT" });
  });
});
