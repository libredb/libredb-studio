/**
 * The package's manifest, libredb-provider.json: Milvus's declaration, its object model, its grants, its console data
 * and the calls its record serves, read as the SDK's validator reads it and held to the legacy declaration, register
 * row and capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (b37f39b0e), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/milvus.json, `legacy-register-row.json`
 * is Milvus's row of packages/grant-register/src/register.json, and `legacy-capabilities.json` is what the legacy
 * `MilvusProvider` answered from `getCapabilities()` and `getLabels()`. The package imports nothing of Studio's core, so
 * the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { milvusSelectQuery, milvusTableQuery } from "../../src/generators";
import record from "../../src/index";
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
  test("the manifest validates with the SDK's validator for the one engine milvus", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["milvus"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its console's dialect and route
    // table, its grants, its object model and its presentation, the editor write path's proof, which names the
    // package's own route table, the maintenance write path's gate, which names the package's own read-only gate,
    // milvusrpc as data, which the legacy language leg stated in code, and the dialect's request functions, which the
    // legacy generators held in code.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect/requestFunctions (added)",
      "/editor/language/consoleData (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
      "/safeguards/writePaths/maintenance/gate/module",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(engine?.editor.dialect?.generators).toBeNull();
    expect(engine?.cautions).toBeUndefined();
  });

  test("the grants equal the legacy register row, and the reasons but the statementRead doc path and the decidesAlone reader, but the digest of the package's own language data", () => {
    const stated = engine?.grants;
    const consoleData = engine?.editor.language.consoleData;
    if (stated === undefined || engine?.statementLanguageData == null || consoleData === undefined)
      throw new Error("The manifest states no grants, no language data or no console data.");
    // The digest is the SHA-256 of the canonical text of the language data and the console data together, as Studio's
    // register census and its providers:key command hash an engine that states a console as data, so a route class is
    // part of what the grant reviewed.
    const digest = createHash("sha256")
      .update(
        canonicalJsonText({ statementLanguageData: engine.statementLanguageData, consoleData }, "statement language"),
      )
      .digest("hex");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false, languageSha256: digest } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's but two: statementRead names the package's doc in place of the legacy one, and
    // decidesAlone names what decides confirmation under the console-route reader, the route a request matches in the
    // console data, where the legacy reason named the legacy provider's guard.ts. The digest's own reason names what its
    // review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    expect(reasons).toEqual({
      ...legacyRow.reasons,
      statementRead: legacyRow.reasons.statementRead.replace(
        "docs/providers/milvus.md, section Agent mode",
        'packages/provider-milvus/docs/milvus.md, "Agent mode and MCP"',
      ),
      decidesAlone:
        "Studio's confirmation gate reads the one route a console request matches, with the console's own grammar over the console data this manifest states, and every one of its 15 routes is a read, so no request asks (vector-family spec 5.7).",
    });
    expect(reasons.statementRead).not.toBe(legacyRow.reasons.statementRead);
    expect(legacyRow.reasons.decidesAlone).toContain("guard.ts");
    expect(reviewed).toStartWith("Milvus: the provider's structural closed route table: 15 routes, every one a read");
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
  });

  test("the function table holds the reader the language data names and the dialect's two request functions, and nothing else", () => {
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "milvusAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "milvusTableQuery" },
      { slot: "/editor/dialect/requestFunctions/select", name: "milvusSelectQuery" },
    ]);
    expect(Object.keys(record.functions?.milvus ?? {}).sort()).toEqual([
      "milvusAgentRequest",
      "milvusSelectQuery",
      "milvusTableQuery",
    ]);
    expect(record.functions?.milvus?.milvusTableQuery).toBe(milvusTableQuery);
    expect(record.functions?.milvus?.milvusSelectQuery).toBe(milvusSelectQuery);
    expect(checkProviderModule(record)).toEqual([]);
  });

  test("the object model states the database container level, the collection kind and no foreign keys, as the legacy capabilities did", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual([{ id: "schema", label: "Database", labelPlural: "Databases" }]);
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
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
    // Nothing of a collection takes a row write or a source edit: the package's console reads only.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites && !kind.acceptsSourceEdits)).toBe(true);
  });

  test("the calls offer console execute with readOnly, cancel, the tree, the source, the panels and maintenance, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "offered", preview: "offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer !== "not-offered")
      .map(([panel]) => panel);
    expect(offered).toEqual(["overview", "tables", "indexes"]);
  });

  test("the calls offer maintenance run and preview, and the engine's two operations both preview", () => {
    expect(manifest.calls.maintenance).toEqual({ run: "offered", preview: "offered" });
    expect(engine?.facets.maintenance).toEqual(["load", "release"]);
    const specs = engine?.facets.maintenanceSpecs ?? [];
    expect(specs.map((spec) => [spec.operation, spec.preview, spec.perEntity, spec.global])).toEqual([
      ["load", true, true, false],
      ["release", true, true, false],
    ]);
    // Release asks for the collection's name typed back, as the legacy spec did; Load asks nothing.
    expect(specs.map((spec) => spec.confirmation)).toEqual([null, "typed-target"]);
    // The legacy load spec states no description, so its member is absent.
    const legacy = legacyCapabilities.capabilities.maintenanceOperationSpecs as Record<
      "load" | "release",
      { description?: string }
    >;
    expect(specs.map((spec) => spec.description ?? undefined)).toEqual([
      legacy.load.description,
      legacy.release.description,
    ]);
  });

  test("the editor write path's proof names an export of the package's own module", async () => {
    // The editor's write path is absent here, so its evidence is the proof form.
    const editor = engine?.safeguards.writePaths.editor as { proof?: { module: string; symbol: string } } | undefined;
    const proof = editor?.proof;
    expect(proof).toEqual({ module: "src/routes.ts", symbol: "MILVUS_ROUTES" });
    if (proof === undefined) throw new Error("The manifest states no proof for the editor's write path.");
    const exported = (await import(`../../${proof.module}`)) as Record<string, unknown>;
    expect(exported[proof.symbol]).toBeDefined();
  });

  test("the maintenance write path's gate names an export of the package's own module", async () => {
    // Load and Release are the engine's only writes, gated by the connection's read-only mode.
    const maintenance = engine?.safeguards.writePaths.maintenance as
      | { reach?: string; gate?: { module: string; symbol: string } }
      | undefined;
    expect(maintenance?.reach).toBe("gated");
    const gate = maintenance?.gate;
    expect(gate).toEqual({ module: "src/write-policy.ts", symbol: "refuseReadOnly" });
    if (gate === undefined) throw new Error("The manifest states no gate for the maintenance write path.");
    const exported = (await import(`../../${gate.module}`)) as Record<string, unknown>;
    expect(typeof exported[gate.symbol]).toBe("function");
  });

  test("every console route the manifest states is a read", () => {
    const routes = engine?.editor.language.consoleData?.routes ?? [];
    expect(routes).toHaveLength(15);
    expect(routes.every((route) => route.class === "read")).toBe(true);
    expect([...new Set(routes.map((route) => route.method))]).toEqual(["POST"]);
  });

  test("the compatibility names the one server image Studio's compose file pins, by its digest", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "milvus",
        product: "Milvus",
        versions: { kind: "list", list: ["3.0.2"] },
        tested: [
          {
            version: "3.0.2",
            image: {
              repository: "milvusdb/milvus",
              digest: "sha256:5f13bf88e110a517911c3e6dd8172454e90042c21e606a868084615a4302c8a0",
            },
          },
        ],
        notes: [
          "A query that names orderByFields is refused by name on a server before Milvus 3.0, before anything is sent.",
        ],
      },
    ]);
  });
});
