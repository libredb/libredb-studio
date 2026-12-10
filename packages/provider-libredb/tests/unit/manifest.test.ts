/**
 * The package's manifest, libredb-provider.json: LibreDB's declaration, its statement language as data, its object
 * model, its grants, its presentation, its sample and the calls its record serves, read as the SDK's validator reads
 * it, the members a test below names held to the legacy register row and provider answers it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (1689df5c3):
 * `legacy-register-row.json` is LibreDB's row of packages/grant-register/src/register.json, and
 * `legacy-capabilities.json` is what the legacy provider's `getCapabilities()` and `getLabels()` answered, written by a
 * tool run at that commit. The package imports nothing of Studio's core, so a test below that holds a member to its
 * legacy text reads it from those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { version } from "@libredb/libredb";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  compileManifestValidator,
  composeObjectModel,
  type EngineGrant,
  type ProviderManifest,
} from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine libredb", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["libredb"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime).toEqual({ entry: "dist/index.mjs" });
  });

  test("the engine reads no SQL text, names its request functions and refreshes its schema by the legacy capabilities' pattern", () => {
    // readsSqlText is false since the package's own reader reads a command, and the request functions are what the
    // legacy generators were.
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
    const grants: Record<string, unknown> = { ...composeEngineGrant(engine?.grants as EngineGrant).grants };
    const { decidesAlone, languageSha256, readsSqlText, metadataEndpoint, ...kept } = grants;
    const legacy: Record<string, unknown> = legacyRow.grants;
    const {
      decidesAlone: legacyDecidesAlone,
      languageSha256: legacyLanguageSha256,
      readsSqlText: legacyReadsSqlText,
      ...legacyKept
    } = legacy;
    // Every other grant is the legacy row's: none differs, is added or is removed. The grammar digest is of the
    // manifest's own text, restated when #3253 left its none members out.
    const digests = engineDigests(engine as NonNullable<typeof engine>);
    expect(kept).toEqual({ ...legacyKept, grammarSha256: digests.grammarSha256 });
    // The three the package changed each differ from the legacy value.
    expect(decidesAlone).not.toEqual(legacyDecidesAlone);
    expect(languageSha256).not.toEqual(legacyLanguageSha256);
    expect(readsSqlText).not.toEqual(legacyReadsSqlText);
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(Object.hasOwn(legacy, "metadataEndpoint")).toBe(false);
    expect(metadataEndpoint).toBe(false);
    expect(grants?.metadataEndpoint).toBe(false);
    expect(grants?.readsSqlText).toBe(false);
    expect(grants?.decidesAlone).toBe(true);
    expect(grants?.languageSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(grants?.languageSha256).toBe(digests.languageSha256);
    // The grammar the gate reads is unchanged but for the none members its text leaves out: the legacy row's digest
    // was taken over the text before #3253 left them out.
    expect(grants?.grammarSha256).not.toBe(legacyRow.grants.grammarSha256);
  });

  test("the reasons keep the legacy register row's but those naming a Studio path, and add the three changed grants'", () => {
    const reasons = engine?.grants?.reasons as Record<string, string> | undefined;
    const { agentExecution, singleWriterFile, statementRead, decidesAlone, languageSha256, readsSqlText, ...kept } =
      reasons ?? {};
    const legacy: Record<string, string> = legacyRow.reasons;
    const {
      agentExecution: legacyAgentExecution,
      singleWriterFile: legacySingleWriterFile,
      statementRead: legacyStatementRead,
      ...legacyKept
    } = legacy;
    // Every other reason is the legacy row's: none differs, is added or is removed.
    expect(kept).toEqual(legacyKept);
    // The three that named a Studio path each differ from the legacy reason.
    expect(agentExecution).not.toEqual(legacyAgentExecution);
    expect(singleWriterFile).not.toEqual(legacySingleWriterFile);
    expect(statementRead).not.toEqual(legacyStatementRead);
    // The three changed grants' reasons are added: the legacy row holds none of them.
    for (const [key, reason] of Object.entries({ decidesAlone, languageSha256, readsSqlText })) {
      expect(Object.hasOwn(legacy, key)).toBe(false);
      expect(reason).toBeString();
    }
    // Each rewritten reason names the package's own module in place of Studio's.
    for (const key of ["agentExecution", "singleWriterFile", "statementRead"]) {
      expect(reasons?.[key]).toMatch(/\(src\/[a-z-]+\.ts\)/);
      expect(reasons?.[key]).not.toContain("docs/providers");
      expect(reasons?.[key]).not.toContain("Studio's read-only file adapter");
    }
  });

  test("the object model states the legacy provider's three kinds at the root container, derived groupings and no foreign key", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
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
    expect(engine?.facets).not.toHaveProperty("maintenance");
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

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "libredb")?.sqlWriting).toBe("standard");
  });
});
