/**
 * The package's manifest, libredb-provider.json: Modbus's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration, register row and
 * capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree as Studio held them: `legacy-declaration.json`
 * is src/lib/db/engine-declarations/modbus.json and `legacy-register-row.json` is Modbus's row of
 * packages/grant-register/src/register.json, both at 8997d948a, after Modbus declared its register map for itself, and
 * `legacy-capabilities.json` is what the legacy `ModbusProvider` answered from `getCapabilities()` and `getLabels()` at
 * a2b360bb6, which 8997d948a left unchanged. The package imports nothing of Studio's core, so
 * the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { readModbusAgentRequest } from "../../src/language";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** Every JSON pointer at which `a` and `b` differ, a member one of them lacks named with what happened to it. */
function differences(a: unknown, b: unknown, at = ""): string[] {
  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (record(a) && record(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((key) => {
      if (!Object.hasOwn(a, key)) return [`${at}/${key} (added)`];
      if (!Object.hasOwn(b, key)) return [`${at}/${key} (removed)`];
      return differences(a[key], b[key], `${at}/${key}`);
    });
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [at];
}

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine modbus", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["modbus"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its cautions (the empty map's
    // `connectWarnings`), its grants, its object model and its presentation, and the editor write path's proof, which
    // names the package's own valve, the statement language data, which the legacy language leg stated in code, and
    // the dialect's request functions, which the legacy generators held in code. The connection, the register map's
    // declared field included, is the declaration's own.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/cautions (added)",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect/requestFunctions (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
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
    expect(text(connection.dialog.labels)?.text).toBe("Register map");
    expect(text(connection.dialog.hints)?.text).toContain("zero-based PDU address");
    expect(text(connection.dialog.placeholders)?.text).toContain('"table": "holding_register"');
    // The register map is Modbus's own declared field, so the box Studio draws for it is the declaration's.
    const [declared] = connection.declaredFields ?? [];
    expect(declared?.name).toBe("registerMap");
    expect(declared?.class).toBe("public");
    expect(declared?.dialog?.control).toEqual({ kind: "textarea", rows: 6 });
  });

  test("the grants equal the legacy register row, and the reasons but the writeReach module, but the digest of the package's own language data and its reason", () => {
    const stated = engine?.grants;
    const data = engine?.statementLanguageData;
    if (stated === undefined || data == null) throw new Error("The manifest states no grants or no language data.");
    // Modbus states no console data, so the digest is the SHA-256 of the language data's canonical text alone, as
    // Studio's register census and its providers:key command hash an engine without a console.
    expect(engine?.editor.language.consoleData).toBeUndefined();
    const digest = createHash("sha256").update(canonicalJsonText(data, "statement language")).digest("hex");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false, languageSha256: digest } as never);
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
    expect(engine?.agent.statementLanguage).toBe("modbusread");
    expect(engine?.statementLanguageData?.name).toBe("modbusread");
    expect(engine?.grants?.grants.statementLanguage).toBe("modbusread");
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
    const objects = engine?.objects;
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

  test("the calls offer console execute with offset and readOnly and the tree, and nothing else", () => {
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
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    });
    expect(Object.values(engine?.facets.monitoring ?? {}).every((offer) => offer === "not-offered")).toBe(true);
    expect(engine?.facets.maintenance).toEqual([]);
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
