/**
 * The package's manifest, libredb-provider.json: Qdrant's declaration, its object model, its grants, its console data
 * and the calls its record serves, read as the SDK's validator reads it and held to the legacy declaration, register
 * row and capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (6e716e6bd), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/qdrant.json, `legacy-register-row.json`
 * is Qdrant's row of packages/grant-register/src/register.json, and `legacy-capabilities.json` is what the legacy
 * `QdrantProvider` answered from `getCapabilities()` and `getLabels()`. The package imports nothing of Studio's core, so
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
  test("the manifest validates with the SDK's validator for the one engine qdrant", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["qdrant"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its console's dialect and route
    // table, its grants, its object model and its presentation, and the editor write path's proof, which names the
    // package's own route table. The statement language data and the dialect's request functions stay as the legacy
    // declaration has them until the items that make each data merge.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/editor/language/consoleData (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
    ]);
    expect(engine?.statementLanguageData).toBeNull();
    expect(engine?.editor.dialect?.generators).toBeNull();
    expect(engine?.cautions).toBeUndefined();
  });

  test("the grants equal the legacy register row, reasons and all", () => {
    // The reasons keep the legacy paths until the switch rewrites them with the package's doc.
    expect(engine?.grants).toEqual({ grants: legacyRow.grants, reasons: legacyRow.reasons } as never);
    expect(engine?.grants?.grants.languageSha256).toBeNull();
  });

  test("the object model states no container level, the collection kind and no foreign keys, as the legacy capabilities did", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(objects.agentWalkScope).toBeNull();
    expect(
      objects.objectKinds.map(
        ({ id, role, label, labelPlural, hasColumns, hasSource, sourceLanguage, countIsListing }) => ({
          id,
          role,
          label,
          labelPlural,
          hasColumns,
          hasSource,
          sourceLanguage,
          countIsListing,
        }),
      ),
    ).toEqual(legacy.objectKinds as never);
    // Nothing of a collection takes a row write or a source edit: the package is read only.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites && !kind.acceptsSourceEdits)).toBe(true);
  });

  test("the calls offer console execute with readOnly, cancel, the tree, the source and the panels, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer !== "not-offered")
      .map(([panel]) => panel);
    expect(offered).toEqual(["overview", "tables", "indexes"]);
    expect(engine?.facets.maintenance).toEqual([]);
  });

  test("the editor write path's proof names an export of the package's own module", async () => {
    // The editor's write path is absent here, so its evidence is the proof form.
    const editor = engine?.safeguards.writePaths.editor as { proof?: { module: string; symbol: string } } | undefined;
    const proof = editor?.proof;
    expect(proof).toEqual({ module: "src/routes.ts", symbol: "QDRANT_ROUTES" });
    if (proof === undefined) throw new Error("The manifest states no proof for the editor's write path.");
    const exported = (await import(`../../${proof.module}`)) as Record<string, unknown>;
    expect(exported[proof.symbol]).toBeDefined();
  });

  test("every console route the manifest states is a read", () => {
    const routes = engine?.editor.language.consoleData?.routes ?? [];
    expect(routes).toHaveLength(17);
    expect(routes.every((route) => route.class === "read")).toBe(true);
    expect([...new Set(routes.map((route) => route.method))].sort()).toEqual(["GET", "POST"]);
  });

  test("the compatibility names the one server image Studio's compose file pins, by its digest", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "qdrant",
        product: "Qdrant",
        versions: { kind: "list", list: ["1.19.1"] },
        tested: [
          {
            version: "1.19.1",
            image: {
              repository: "ghcr.io/qdrant/qdrant/qdrant",
              digest: "sha256:808d42530f48a2b88abe960165ffe81e9ec71f505d72e6404145444e0e085822",
            },
          },
        ],
        notes: [
          "A request that names a key or a value a version gate holds is refused by name on a server older than that gate, before anything is sent.",
        ],
      },
    ]);
  });
});
