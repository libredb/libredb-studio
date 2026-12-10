/**
 * The package's manifest, libredb-provider.json: Weaviate's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it, the members a test below names held to the legacy register row
 * and capabilities it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (573a67f6e), as
 * Studio held them: `legacy-register-row.json` is Weaviate's row of packages/grant-register/src/register.json, and
 * `legacy-capabilities.json` is what the legacy `WeaviateProvider` answered from `getCapabilities()` and `getLabels()`.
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
import { weaviateSelectQuery, weaviateTableQuery } from "../../src/generators";
import record from "../../src/index";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import { WEAVIATE_CONSOLE, WEAVIATE_ROUTES } from "../../src/routes";
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** Fills a caution's `{name}` slots from `values`, as Studio fills a caution an open answers. */
function fill(sentence: string, values: Record<string, number>): string {
  return sentence.replace(/\{(\w+)\}/g, (_slot, name: string) => String(values[name]));
}

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine weaviate", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["weaviate"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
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
        "docs/providers/weaviate.md section 15",
        'packages/provider-weaviate/docs/weaviate.md, "Agent mode and MCP"',
      ),
      decidesAlone:
        "Studio's confirmation gate reads the one route a console request matches, with the console's own grammar over the console data this manifest states, and every one of its 17 routes is a read, so no request asks (#1566, spec 3.4).",
    });
    expect(reasons.statementRead).not.toBe(legacyRow.reasons.statementRead);
    expect(legacyRow.reasons.decidesAlone).toContain("guard.ts");
    expect(reviewed).toStartWith("Weaviate: the provider's structural closed route table: 17 routes, every one a read");
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
  });

  test("the function table holds the reader the language data names and the dialect's two request functions, and nothing else", () => {
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "weaviateAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "weaviateTableQuery" },
      { slot: "/editor/dialect/requestFunctions/select", name: "weaviateSelectQuery" },
    ]);
    expect(Object.keys(record.functions?.weaviate ?? {}).sort()).toEqual([
      "weaviateAgentRequest",
      "weaviateSelectQuery",
      "weaviateTableQuery",
    ]);
    expect(record.functions?.weaviate?.weaviateTableQuery).toBe(weaviateTableQuery);
    expect(record.functions?.weaviate?.weaviateSelectQuery).toBe(weaviateSelectQuery);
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
          ...(hasColumns ? { hasColumns } : {}),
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

  test("the console data is the route table module's dialect and its 17 routes, each a read, in the module's order", () => {
    // The data Studio's editor draws, completes and parses a tab's text by, and the confirmation gate reads route
    // classes from, is the dialect and the table the record parses every request with: the dialect less its id (the
    // engine's Monaco id), each route's path parameters and query keys as lists in the table's own order, left out where
    // it has none (#3253), a key's words only where the module states them, and no route's body schema, which the
    // record alone reads.
    const language = engine?.editor.language;
    expect(language?.monacoId).toBe(WEAVIATE_CONSOLE.id);
    const { id: _id, ...dialect } = WEAVIATE_CONSOLE;
    expect(language?.consoleData).toEqual({
      dialect,
      routes: WEAVIATE_ROUTES.map(({ method, template, op, class: kind, params, query, body }) => {
        const paramList = Object.entries(params).map(([name, held]) => ({ name, kind: held }));
        const queryList = Object.entries(query).map(([name, key]) =>
          "words" in key ? { name, kind: key.kind, words: key.words } : { name, kind: key.kind },
        );
        const stated: Record<string, unknown> = { method, template, op, class: kind, body };
        if (paramList.length > 0) stated.params = paramList;
        if (queryList.length > 0) stated.query = queryList;
        return stated;
      }),
    } as never);
    expect(language?.consoleData?.routes).toHaveLength(17);
    expect(language?.consoleData?.routes.every((route) => route.class === "read")).toBe(true);
  });

  test("the editor write path's proof names an export of the package's own module", async () => {
    // The editor's write path is absent here, so its evidence is the proof form.
    const editor = engine?.safeguards.writePaths.editor as { proof?: { module: string; symbol: string } } | undefined;
    const proof = editor?.proof;
    expect(proof).toEqual({ module: "src/routes.ts", symbol: "WEAVIATE_ROUTES" });
    if (proof === undefined) throw new Error("The manifest states no proof for the editor's write path.");
    const exported = (await import(`../../${proof.module}`)) as Record<string, unknown>;
    expect(exported[proof.symbol]).toBeDefined();
  });

  test("the below-floor caution, filled with a version's three numbers, reads as the legacy warning", () => {
    expect(engine?.cautions).toHaveLength(1);
    const [caution] = engine?.cautions ?? [];
    expect(caution?.id).toBe("below-floor");
    expect(caution?.values).toEqual([
      { name: "major", kind: "count" },
      { name: "minor", kind: "count" },
      { name: "patch", kind: "count" },
    ]);
    // The legacy `belowFloorWarning` for a server reporting 1.36.9, at 573a67f6e.
    expect(fill(caution?.sentence ?? "", { major: 1, minor: 36, patch: 9 })).toBe(
      "This Weaviate server is 1.36.9, older than 1.37, the oldest line Studio supports; nothing below it is tested.",
    );
  });

  test("the compatibility names the three server images Studio's compose file pins, by their digests", () => {
    const repository = "cr.weaviate.io/semitechnologies/weaviate";
    expect(manifest.compatibility).toEqual([
      {
        engine: "weaviate",
        product: "Weaviate",
        versions: { kind: "list", list: ["1.37.4", "1.38.22", "1.40.2"] },
        tested: [
          {
            version: "1.40.2",
            image: { repository, digest: "sha256:0083587dc01f33112e5406ce9b471df1abea480c71a0407af903929a389ae08a" },
          },
          {
            version: "1.38.22",
            image: { repository, digest: "sha256:3b114db3992b8b4a62b623112b21a3d18c589e084dd9954b87b8d2ef08c6645c" },
          },
          {
            version: "1.37.4",
            image: { repository, digest: "sha256:fcd0d4dfe70ed38feb2c12df58f991f3437bdf34ac022d978a48844c3ac86ea0" },
          },
        ],
        notes: [
          "An open of a server older than 1.37 answers the below-floor caution: nothing below that line is tested.",
        ],
      },
    ]);
  });
});

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "weaviate")?.sqlWriting).toBe("standard");
  });
});
