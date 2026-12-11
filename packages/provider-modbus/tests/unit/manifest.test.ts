/**
 * The package's manifest, libredb-provider.json: Modbus's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it, the members a test below names held to the legacy register row
 * and capabilities it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree as Studio held them:
 * `legacy-register-row.json` is Modbus's row of packages/grant-register/src/register.json at 8997d948a, after Modbus
 * declared its register map for itself, and `legacy-capabilities.json` is what the legacy `ModbusProvider` answered
 * from `getCapabilities()` and `getLabels()` at a2b360bb6, which 8997d948a left unchanged. The package imports nothing
 * of Studio's core, so a test below that holds a member to its legacy text reads it from those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  compileManifestValidator,
  composeObjectModel,
  type EngineGrant,
  type ProviderManifest,
} from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { readModbusAgentRequest } from "../../src/language";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine modbus", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["modbus"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("modbus offers Host, Port and the register map, and no credential at all", () => {
    // Ported from tests/unit/db/modbus/declared-facts.test.ts over the manifest's connection, which Studio's dialog
    // reads. Modbus TCP defines no authentication, so a credential box would be a control with nothing behind it.
    const connection = engine?.connection;
    if (connection === undefined) throw new Error("The manifest states no connection.");
    expect(connection.fields).toEqual(["host", "port", "registerMap"]);
    for (const credential of ["user", "password", "authMethod", "privateKey"]) {
      expect(connection.fields).not.toContain(credential);
    }
    // The map is named and explained, because an empty box on an engine with no discovery looks like a broken
    // connection rather than an unnamed device.
    const text = (rows: readonly { field: string; text: string }[]) => rows.find((row) => row.field === "registerMap");
    expect(text(connection.dialog?.labels ?? [])?.text).toBe("Register map");
    expect(text(connection.dialog?.hints ?? [])?.text).toContain("zero-based PDU address");
    expect(text(connection.dialog?.placeholders ?? [])?.text).toContain('"table": "holding_register"');
    // The register map is Modbus's own declared field, so the box Studio draws for it is the declaration's.
    const [declared] = connection.declaredFields ?? [];
    expect(declared?.name).toBe("registerMap");
    expect(declared?.class).toBe("public");
    expect(declared?.dialog?.control).toEqual({ kind: "textarea", rows: 6 });
  });

  test("the grants equal the legacy register row, and the reasons but the writeReach module, but the digest of the package's own language data and its reason", () => {
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    const data = engine?.statementLanguageData;
    if (stated === undefined || data == null) throw new Error("The manifest states no grants or no language data.");
    // Modbus states no console data, so the digest is the SHA-256 of the language data's canonical text alone, as
    // Studio's register census and its providers:key command hash an engine without a console.
    expect(engine?.editor.language.consoleData).toBeUndefined();
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    const digests = engineDigests(engine as NonNullable<typeof engine>);
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, ...digests, metadataEndpoint: false } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's but writeReach's, whose module is the package's own valve where the legacy
    // reason named the provider's file in Studio's tree. The digest's own reason names what its review covered.
    const { languageSha256: reviewed, writeReach, ...reasons } = stated.reasons as Record<string, string>;
    const { writeReach: legacyWriteReach, ...legacyReasons } = legacyRow.reasons;
    expect(reasons).toEqual(legacyReasons);
    expect(legacyWriteReach).toContain("providers/industrial/modbus/valve.ts");
    expect(writeReach).toBe(
      legacyWriteReach.replace("src/lib/db/providers/industrial/modbus/valve.ts", "src/valve.ts"),
    );
    expect(writeReach).not.toContain("src/lib");
    expect(reviewed).toStartWith("Modbus: the provider's structural closed table: five request builders");
    expect(stated.grants.statementLanguage).toBe(data.name);
  });

  test("modbusread names modbus, the agent's name for the only read request language Modbus runs", () => {
    // Ported from tests/unit/db/modbus/declared-facts.test.ts: the fence tag Studio reads a modbusread block by is the
    // manifest's fence alias, and the language the grant and the agent name is the data's.
    expect(engine?.editor.fenceAliases).toEqual(["modbusread"]);
    expect(engine?.agent?.statementLanguage).toBe("modbusread");
    expect(engine?.statementLanguageData?.name).toBe("modbusread");
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.statementLanguage).toBe("modbusread");
  });

  test("the entry's record carries the function table its manifest names", () => {
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "modbusAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "modbusTreeRequest" },
      { slot: "/editor/dialect/requestFunctions/select", name: "modbusTreeRequest" },
    ]);
    expect(Object.keys(record.functions?.modbus ?? {}).sort()).toEqual(["modbusAgentRequest", "modbusTreeRequest"]);
    expect(record.functions?.modbus?.modbusAgentRequest).toBe(readModbusAgentRequest);
    expect(checkProviderModule(record)).toEqual([]);
  });

  test("the object model states one unit level, the four tables as relations and no foreign keys, as the legacy capabilities did", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(objects.containersNameKinds).toBe(legacy.containersNameKinds);
    expect(objects.tablesAreDerivedGroupings).toBe(legacy.tablesAreDerivedGroupings);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(objects.objectKinds.map(({ id, label, labelPlural, role }) => ({ id, label, labelPlural, role }))).toEqual(
      legacy.objectKinds as never,
    );
    // Nothing of a point has source, columns or a row write: a point is a name the map gives an address.
    expect(objects.objectKinds.every((kind) => !kind.hasSource && !kind.hasColumns && !kind.acceptsRowWrites)).toBe(
      true,
    );
  });

  test("the calls offer console execute with offset and readOnly, the tree and the overview panel, and nothing else", () => {
    // No `sessions` on execute: the editor's session runs requests too, as the agent's read-only session does.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["offset", "readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "not-offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    // The overview alone, which 1.3 answered from the map; every other panel 1.3 answered empty.
    expect(
      Object.entries(engine?.facets.monitoring ?? {})
        .filter(([, offer]) => offer === "offered")
        .map(([panel]) => panel),
    ).toEqual(["overview"]);
    expect(engine?.facets).not.toHaveProperty("maintenance");
    // An absent refresh pattern re-reads the tree after no statement, as the legacy "(?!)" did.
    expect(legacyCapabilities.capabilities.schemaRefreshPattern).toBe("(?!)");
    expect(engine?.editor.schemaRefresh).toBeUndefined();
  });

  test("the editor write path's proof names an export of the package's own module", async () => {
    const legacyProof = legacyCapabilities.capabilities.writeReach.editor.proof;
    const proof = (engine?.safeguards.writePaths.editor as { proof?: unknown } | undefined)?.proof;
    expect(proof).toEqual({ module: "src/valve.ts", symbol: legacyProof.symbol });
    const valve = (await import("../../src/valve")) as Record<string, unknown>;
    expect(typeof valve[legacyProof.symbol]).toBe("function");
  });

  test("the empty register map caution is the legacy sentence", () => {
    // The legacy provider's `connectWarnings()` for an empty map, at a2b360bb6.
    expect(engine?.cautions).toEqual([
      {
        id: "empty-register-map",
        sentence:
          "This connection carries no register map, so nothing was read from the device: all that was measured is that the address answered a TCP connection. Modbus has no discovery, so until a map names a point there is nothing to read.",
      },
    ]);
  });

  test("the compatibility names the fixture image the package's compose file pins, by its digest, and so declares no relative", () => {
    // The product is the engine's own display name: a product of another name is read as a wire-compatible relative,
    // which Studio's login line lists beside the engines, and the legacy engine had none. The image keeps its name.
    expect(engine?.displayName).toBe("Modbus");
    expect(manifest.compatibility?.[0]?.product).toBe(engine?.displayName);
    expect(manifest.compatibility).toEqual([
      {
        engine: "modbus",
        product: "Modbus",
        versions: { kind: "list", list: ["2.3.0"] },
        tested: [
          {
            version: "2.3.0",
            image: {
              repository: "oitc/modbus-server",
              digest: "sha256:32bfe144512e1f070cf7e7e2513cdcb774d74db142ee5dbad45b21d6d705ab97",
            },
          },
        ],
        notes: [
          "The pinned fixture serves several clients at once; the single-client lockout the agent's pacing answers was measured on a libmodbus device built for the agent boundary capture.",
        ],
      },
    ]);
  });
});

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "modbus")?.sqlWriting).toBe("standard");
  });
});
