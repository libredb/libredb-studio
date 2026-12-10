/**
 * The package's manifest, libredb-provider.json: Qdrant's declaration, its object model, its grants, its console data
 * and the calls its record serves, read as the SDK's validator reads it, the members a test below names held to the
 * legacy register row and capabilities it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (6e716e6bd), as
 * Studio held them: `legacy-register-row.json` is Qdrant's row of packages/grant-register/src/register.json, and
 * `legacy-capabilities.json` is what the legacy `QdrantProvider` answered from `getCapabilities()` and `getLabels()`.
 * The package imports nothing of Studio's core, so a test below that holds a member to its legacy text reads it from
 * those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import { compileManifestValidator, composeObjectModel, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { qdrantSelectQuery, qdrantTableQuery } from "../../src/generators";
import record from "../../src/index";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine qdrant", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["qdrant"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the dialect names no generator of Studio's table, and the engine states no caution", () => {
    expect(engine?.editor.dialect?.generators).toBeUndefined();
    expect(engine?.cautions).toBeUndefined();
  });

  test("the grants equal the legacy register row, and the reasons but the statementRead doc path and the decidesAlone reader, but the digest of the package's own language data", () => {
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    const consoleData = engine?.editor.language.consoleData;
    if (stated === undefined || engine?.statementLanguageData == null || consoleData === undefined)
      throw new Error("The manifest states no grants, no language data or no console data.");
    // The digest is the SHA-256 of the canonical text of the language data and the console data together, as Studio's
    // register census and its providers:key command hash an engine that states a console as data, so a route class is
    // part of what the grant reviewed.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    const digests = engineDigests(engine as NonNullable<typeof engine>);
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, ...digests, metadataEndpoint: false } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's but two: statementRead names the package's doc in place of the legacy one, and
    // decidesAlone names what decides confirmation under the console-route reader, the route a request matches in the
    // console data, where the legacy reason named the legacy provider's guard.ts. The digest's own reason names what its
    // review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    expect(reasons).toEqual({
      ...legacyRow.reasons,
      statementRead: legacyRow.reasons.statementRead.replace(
        "docs/providers/qdrant.md, section Agent mode",
        'packages/provider-qdrant/docs/qdrant.md, "Agent mode and MCP"',
      ),
      decidesAlone:
        "Studio's confirmation gate reads the one route a console request matches, with the console's own grammar over the console data this manifest states, and every one of its 17 routes is a read, so no request asks (vector-family spec 6.7).",
    });
    expect(reasons.statementRead).not.toBe(legacyRow.reasons.statementRead);
    expect(legacyRow.reasons.decidesAlone).toContain("guard.ts");
    expect(reviewed).toStartWith("Qdrant: the provider's structural closed route table: 17 routes, every one a read");
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
  });

  test("the function table holds the reader the language data names and the dialect's two request functions, and nothing else", () => {
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "qdrantAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "qdrantTableQuery" },
      { slot: "/editor/dialect/requestFunctions/select", name: "qdrantSelectQuery" },
    ]);
    expect(Object.keys(record.functions?.qdrant ?? {}).sort()).toEqual([
      "qdrantAgentRequest",
      "qdrantSelectQuery",
      "qdrantTableQuery",
    ]);
    expect(record.functions?.qdrant?.qdrantTableQuery).toBe(qdrantTableQuery);
    expect(record.functions?.qdrant?.qdrantSelectQuery).toBe(qdrantSelectQuery);
    expect(checkProviderModule(record)).toEqual([]);
  });

  test("the object model states no container level, the collection kind and no foreign keys, as the legacy capabilities did", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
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
    expect(engine?.facets).not.toHaveProperty("maintenance");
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

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "qdrant")?.sqlWriting).toBe("standard");
  });
});
