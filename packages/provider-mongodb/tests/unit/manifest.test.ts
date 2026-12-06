/**
 * The package's manifest, libredb-provider.json: MongoDB's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration, register row and capabilities
 * it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at 99045ca7a, as Studio held them, by a
 * tool run once: `legacy-declaration.json` is src/lib/db/engine-declarations/mongodb.json, byte for byte;
 * `legacy-register-row.json` is MongoDB's row of packages/grant-register/src/register.json; and
 * `legacy-capabilities.json` is what the legacy `MongoDBProvider` answered from `getCapabilities()` and `getLabels()`.
 * The FerretDB entry restates the row of Studio's wire compatibility table (src/lib/db/compatibility.ts,
 * `WIRE_COMPATIBLE_ENGINES`) served through mongodb, written here as a literal. The package imports nothing of Studio's
 * core, so the move's every difference is stated here against those copies.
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
  test("the manifest validates with the SDK's validator for the one engine mongodb", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["mongodb"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register, or one the move leaves behind:
    // - the paste's claims, the prefixes of the texts the package's own paste reader reads on Studio's server, under
    //   the legacy reader's name;
    // - the dialect, named as the tab type MongoDB's tabs are stored under, whose request functions are Studio's own
    //   generator row's `table` and `select` for JSON, which wrote MongoDB's find envelopes; a dialect stated with
    //   request functions offers no count query, and Profile was Studio's own aggregate, which no package states;
    // - the tokenizer and completion table stated beside Studio's json language, which read the cursor's position in a
    //   request for the collections and fields Studio's own MongoDB completion offered (tests/unit/completions.test.ts);
    // - the schema refresh pattern of the legacy capabilities, its grants, its object model and its presentation;
    // - `insertDocuments`, Studio's own writer of Generate Test Data's insertMany command, which no package states;
    // - the statement language data, the mongo language Studio's module leg spoke, stated with the package's readers
    //   (tests/unit/language.test.ts holds it to the legacy leg);
    // - the container discovery Studio's CapRover discovery held in its own tables (tests/unit/discovery.test.ts).
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/connectionString/paste/claims (added)",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/discovery (added)",
      "/editor/dialect",
      "/editor/language/completionData (added)",
      "/editor/language/tokenizerData (added)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/sqlWriting/insertDocuments",
      "/statementLanguageData",
    ]);
    expect(legacyDeclaration.connection.connectionString.paste.reader).toBe("pasteReader");
    expect(legacyDeclaration.editor.dialect).toBeNull();
    expect(engine?.editor.dialect).toEqual({
      name: "mongodb",
      offersColumnProfiling: true,
      offersCodeGeneration: true,
      offersCountQuery: true,
      offersSqlExport: true,
      historyMask: null,
      generators: null,
      requestFunctions: { table: "mongodbTable", select: "mongodbSelect", count: "mongodbCount" },
    });
    expect([legacyDeclaration.sqlWriting.insertDocuments, engine?.sqlWriting?.insertDocuments]).toEqual([
      "insertDocuments",
      null,
    ]);
    // The legacy declaration stated no language data, since Studio's module leg spoke mongo; the package states it,
    // named as that leg was, and the editor's language stays JSON, the tokenizer and completion table stated beside it.
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(engine?.statementLanguageData?.name).toBe(legacyDeclaration.agent.statementLanguage);
    const { tokenizerData, completionData, ...drawn } = engine?.editor.language ?? {};
    expect(drawn).toEqual(legacyDeclaration.editor.language as never);
    expect(tokenizerData).toBeDefined();
    expect(completionData).toBeDefined();
    // The schema refresh is the legacy capabilities' pattern, read without regard to case as Studio read it.
    expect(engine?.editor.schemaRefresh).toEqual({
      source: legacyCapabilities.capabilities.schemaRefreshPattern,
      flags: "i",
    });
    // Every write path stays open, as the legacy declaration states it: MongoDB runs what a person types.
    expect(engine?.safeguards.writePaths).toEqual(legacyDeclaration.safeguards.writePaths as never);
  });

  test("the grants equal the legacy register row but the language digest and the reasons that named Studio's files", () => {
    const stated = engine?.grants;
    if (stated === undefined) throw new Error("The manifest states no grants.");
    // The language is stated as data, so its digest is the repository's key command's over the data, where the legacy
    // row's was null; no legacy reason named a file of Studio's or a document, so every reason is the row's, and the
    // digest's own reason names the package's readers.
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect({ ...stated.grants, languageSha256: null }).toEqual({
      ...legacyRow.grants,
      metadataEndpoint: false,
    } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    expect(stated.grants.languageSha256).toMatch(/^[0-9a-f]{64}$/);
    const { languageSha256: languageReason, ...rowReasons } = stated.reasons as Record<string, string>;
    expect(rowReasons).toEqual(legacyRow.reasons);
    expect(languageReason).toContain("src/agent-request.ts");
    expect(languageReason).toContain("src/inventory-check.ts");
    for (const reason of Object.values(stated.reasons as Record<string, string>)) {
      expect(reason).not.toContain("src/lib");
      expect(reason).not.toContain("docs/");
    }
    // The command redaction names the reader the package's function table exports, and the confirmation does not decide
    // alone, so Studio's SQL keyword reading stays in front of the reader.
    expect(stated.grants.redaction).toEqual({ kind: "command", reader: "redactionReader" });
    expect(stated.grants.decidesAlone).toBe(false);
    expect(stated.grants.statementLanguage).toBe(legacyDeclaration.agent.statementLanguage);
  });

  test("the object model states the one database level and the collection and view kinds, as the legacy capabilities did", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerLevels.map(({ label }) => label)).toEqual(["Database"]);
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    // The legacy capabilities stated no derived grouping: a collection is a stored object.
    expect(objects.tablesAreDerivedGroupings).toBe(false);
    // Each legacy kind's stated members, as the manifest states them; an absent legacy member reads as the manifest's
    // false, or null for the source language.
    expect(objects.objectKinds.map(({ id }) => id)).toEqual(legacy.objectKinds.map(({ id }) => id));
    objects.objectKinds.forEach((kind, index) => {
      const stated: Record<string, unknown> = legacy.objectKinds[index] ?? {};
      expect(kind).toMatchObject(stated);
      for (const flag of ["hasSource", "hasColumns", "acceptsSourceEdits", "acceptsRowWrites"] as const) {
        if (!Object.hasOwn(stated, flag))
          expect({ kind: kind.id, flag, value: kind[flag] }).toEqual({ kind: kind.id, flag, value: false });
      }
      if (!Object.hasOwn(stated, "sourceLanguage")) expect(kind.sourceLanguage).toBeNull();
    });
  });

  test("the calls offer console execute with readOnly, the tree, Source, maintenance run, the monitoring panel and the agent reading, and nothing else", () => {
    // The legacy provider held no cancel, no scope and no transaction, and its key-space walk is Redis's alone. The
    // agent reading answers the language's two curated readings, the legacy agent leg's plan and profile tools.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
      agent: { reading: "offered" },
    });
    // The legacy capabilities' four maintenance operations and the facets' seven panels and six readings, as declared.
    expect(engine?.facets.maintenance).toEqual(legacyCapabilities.capabilities.maintenanceOperations as never);
    expect(Object.values(engine?.facets.monitoring ?? {})).toEqual(Array(7).fill("offered"));
    expect(engine?.facets.agentReadings).toEqual([
      "sessions",
      "slow-queries",
      "table-stats",
      "index-stats",
      "storage",
      "health",
    ]);
  });

  test("the paste is read by the package's reader, which claims mongodb:// and mongodb+srv://", () => {
    expect(engine?.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["mongodb://"],
      claims: ["mongodb://", "mongodb+srv://"],
    });
    // The default port is the one the connection declares and the legacy capabilities answered, which the dialog
    // fills where a pasted text names no port.
    expect(engine?.connection.defaults).toEqual({ port: 27017 });
    expect(legacyCapabilities.capabilities.defaultPort).toBe(27017);
    // The connection string is still accepted whole, and the dialog still offers it.
    expect(engine?.connection.connectionString.accepted).toBe(true);
    expect(engine?.connection.connectionString.dialogOffersUri).toBe(true);
  });

  test("the compatibility entries name MongoDB at the three probed servers and FerretDB with the legacy caveats", () => {
    const [mongodb, ferretdb, ...rest] = manifest.compatibility;
    expect(rest).toEqual([]);
    // The three servers the fixtures' buildInfo captures came from.
    expect(mongodb).toEqual({
      engine: "mongodb",
      product: "MongoDB",
      versions: { kind: "list", list: ["9.0.4", "8.3.11", "7.0.43"] },
      tested: [{ version: "9.0.4" }, { version: "8.3.11" }, { version: "7.0.43" }],
    });
    // The legacy row: FerretDB, tier full, probed as "FerretDB 2.7.0 (MongoDB 7.0.77 wire)", its three caveats in their
    // order after the note that keeps the wire version it advertised.
    expect(ferretdb).toEqual({
      engine: "mongodb",
      product: "FerretDB",
      versions: { kind: "list", list: ["2.7.0"] },
      tested: [{ version: "2.7.0" }],
      notes: [
        "Probed as FerretDB 2.7.0, which advertises the MongoDB 7.0.77 wire.",
        "Sign in with the credentials of FerretDB's PostgreSQL backend; authMechanism=PLAIN is rejected.",
        "The version shown is the MongoDB wire version FerretDB advertises, not its own build number.",
        "FerretDB needs its own PostgreSQL backend, so it is a two-container deployment rather than one image.",
      ],
    });
  });
});
