/**
 * The package's manifest, libredb-provider.json: Modbus's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration, register row and
 * capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (a2b360bb6), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/modbus.json, `legacy-register-row.json`
 * is Modbus's row of packages/grant-register/src/register.json, and `legacy-capabilities.json` is what the legacy
 * `ModbusProvider` answered from `getCapabilities()` and `getLabels()`. The package imports nothing of Studio's core, so
 * the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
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
    // names the package's own valve. The language data, the connection field and the click requests stay as the
    // legacy declaration has them until the items that make each data merge.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/cautions (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
    ]);
  });

  test("the grants equal the legacy register row, reasons and all", () => {
    // The reasons keep the legacy path in writeReach's until the switch rewrites them with the package's doc.
    expect(engine?.grants).toEqual({ grants: legacyRow.grants, reasons: legacyRow.reasons } as never);
    expect(engine?.grants?.grants.languageSha256).toBeNull();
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

  test("the calls offer console execute with readOnly and the tree, and nothing else", () => {
    // No `sessions` on execute: the editor's session runs requests too, as the agent's read-only session does.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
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

  test("the compatibility names the fixture image Studio's compose file pins, by its digest", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "modbus",
        product: "oitc modbus-server",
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
