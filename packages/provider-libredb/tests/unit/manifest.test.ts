/**
 * The package's manifest, libredb-provider.json: LibreDB's declaration, its statement language as data, its object
 * model, its grants, its presentation, its sample and the calls its record serves, read as the SDK's validator reads it
 * and held to the legacy declaration, register row and provider answers it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (1689df5c3):
 * `legacy-declaration.json` is src/lib/db/engine-declarations/libredb.json byte for byte, `legacy-register-row.json`
 * is LibreDB's row of packages/grant-register/src/register.json, and `legacy-capabilities.json` is what the legacy
 * provider's `getCapabilities()` and `getLabels()` answered, written by a tool run at that commit. The package imports
 * nothing of Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { version } from "@libredb/libredb";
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
  test("the manifest validates with the SDK's validator for the one engine libredb", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["libredb"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime).toEqual({ entry: "dist/index.mjs" });
  });

  test("the engine entry equals LibreDB's legacy declaration but the rows this package states as data", () => {
    // The statement language the legacy agent leg held in code (libredbkv), the request functions the legacy generators
    // were, the editor grammar the legacy Monarch registration was, the schema refresh pattern the legacy capabilities
    // answered, readsSqlText false since the package's own reader reads a command, and the object model, the grants, the
    // presentation and the sample Studio's code, register and sample table stated.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect/requestFunctions (added)",
      "/editor/language/tokenizerData (added)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/sample (added)",
      "/sqlText/readsSqlText",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
    expect(engine?.sqlText?.readsSqlText).toBe(false);
    expect(engine?.editor.dialect?.requestFunctions).toEqual({
      table: "libredbTableQuery",
      select: "libredbSelectQuery",
    });
    expect(engine?.editor.schemaRefresh).toEqual({
      source: legacyCapabilities.capabilities.schemaRefreshPattern,
      // Studio tests the pattern in any case, as it tested the legacy provider's, so the one flag the member takes is i.
      flags: "i",
    });
  });

  test("the grants equal the legacy register row but readsSqlText, decidesAlone, languageSha256 and metadataEndpoint", () => {
    const grants = engine?.grants?.grants as Record<string, unknown> | undefined;
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(differences(legacyRow.grants, grants)).toEqual([
      "/decidesAlone",
      "/languageSha256",
      "/metadataEndpoint (added)",
      "/readsSqlText",
    ]);
    expect(grants?.metadataEndpoint).toBe(false);
    expect(grants?.readsSqlText).toBe(false);
    expect(grants?.decidesAlone).toBe(true);
    expect(grants?.languageSha256).toMatch(/^[0-9a-f]{64}$/);
    // The grammar digest is kept: the grammar the gate reads is unchanged, and Redis kept the same digest.
    expect(grants?.grammarSha256).toBe(legacyRow.grants.grammarSha256);
  });

  test("the reasons keep the legacy register row's but those naming a Studio path, and add the three changed grants'", () => {
    const reasons = engine?.grants?.reasons as Record<string, string> | undefined;
    expect(differences(legacyRow.reasons, reasons)).toEqual([
      "/agentExecution",
      "/decidesAlone (added)",
      "/languageSha256 (added)",
      "/readsSqlText (added)",
      "/singleWriterFile",
      "/statementRead",
    ]);
    // Each rewritten reason names the package's own module in place of Studio's.
    for (const key of ["agentExecution", "singleWriterFile", "statementRead"]) {
      expect(reasons?.[key]).toMatch(/\(src\/[a-z-]+\.ts\)/);
      expect(reasons?.[key]).not.toContain("docs/providers");
      expect(reasons?.[key]).not.toContain("Studio's read-only file adapter");
    }
  });

  test("the object model states the legacy provider's three kinds at the root container, derived groupings and no foreign key", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(
      objects.objectKinds.map(({ id, role, label, labelPlural, hasColumns }) => ({
        id,
        role,
        label,
        labelPlural,
        hasColumns,
      })),
    ).toEqual(legacy.objectKinds as never);
    expect(objects.objectKinds.every((kind) => !kind.hasSource && !kind.acceptsRowWrites)).toBe(true);
    expect(objects.tablesAreDerivedGroupings).toBe(legacy.tablesAreDerivedGroupings);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
  });

  test("the presentation's labels are the legacy provider's, its statement language sentence now the language's writtenIn", () => {
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(engine?.presentation?.labels).toEqual(labels);
    expect(engine?.statementLanguageData?.agent?.text.writtenIn).toBe(statementLanguage);
    expect(engine?.presentation?.color).toBe("hue-violet");
  });

  test("the calls offer console execute with readOnly, the tree and the panels, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "not-offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "tables", "storage"]);
    expect(engine?.facets.maintenance).toEqual([]);
  });

  test("the sample is the one Studio's sample table stated: its name, its copy's file name, and the package's own asset with the pinned digest and size", () => {
    // LibreDB's row of SAMPLES in src/lib/seed/samples.ts at 1689df5c3; the seed id, the two variables and the roles
    // follow from the engine id and the grants, so the member states none of them. ./sample-asset.test.ts holds the
    // asset's bytes to the digest and size.
    expect(engine?.sample).toEqual({
      name: "Sample (LibreDB)",
      fileName: "sample.libredb",
      asset: "sample/sample.libredb",
      sha256: "33ab4d1d0d513f370784f4a9d0f06d2ded759b67de310d7372ef4243f2a506da",
      bytes: 761,
    });
  });

  test("the compatibility names one product, LibreDB, tested on the driver the package bundles", () => {
    expect(manifest.compatibility).toEqual([
      { engine: "libredb", product: "LibreDB", versions: { kind: "list", list: [version] }, tested: [{ version }] },
    ]);
    expect(version).toBe("0.2.2");
  });
});
