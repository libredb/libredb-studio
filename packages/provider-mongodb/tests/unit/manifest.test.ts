/**
 * The package's manifest, libredb-provider.json: MongoDB's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it, the members a test below names held to the legacy declaration,
 * register row and capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at 99045ca7a, as Studio held them, by a
 * tool run once: `legacy-declaration.json` is src/lib/db/engine-declarations/mongodb.json, byte for byte;
 * `legacy-register-row.json` is MongoDB's row of packages/grant-register/src/register.json; and
 * `legacy-capabilities.json` is what the legacy `MongoDBProvider` answered from `getCapabilities()` and `getLabels()`.
 * The FerretDB entry restates the row of Studio's wire compatibility table (src/lib/db/compatibility.ts,
 * `WIRE_COMPATIBLE_ENGINES`) served through mongodb, written here as a literal. The package imports nothing of Studio's
 * core, so a test below that holds a member to its legacy text reads it from those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import { compileManifestValidator, composeObjectModel, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

describe("the manifest", () => {
  test("the manifest declares authSource as its own connection field, with the class and roles core gave it", () => {
    // The base's roles (#3309): the database the credentials live in is stored identity, framed in the agent identity
    // and the provider cache key, not in the server fingerprint, and drawn in the open as a free monospace box whose save
    // writes the text unless it is empty, under the dialog's own label and example.
    expect(engine?.connection.fields).toContain("authSource");
    expect(engine?.connection.declaredFields).toEqual([
      {
        name: "authSource",
        class: "identity",
        cacheKey: true,
        fingerprint: false,
        agentIdentity: true,
        dialog: { control: { kind: "text", typing: "free", monospace: true }, save: "nonEmpty", icon: "key" },
      },
    ]);
    expect(engine?.connection.dialog?.labels).toContainEqual({ field: "authSource", text: "Authentication Database" });
    expect(engine?.connection.dialog?.placeholders).toContainEqual({ field: "authSource", text: "admin" });
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    expect(stated?.grants.connectionFieldClasses).toEqual([{ field: "authSource", class: "identity" }]);
  });

  test("the manifest validates with the SDK's validator for the one engine mongodb", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["mongodb"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine states MongoDB's dialect, language data and schema refresh as data, keeps the legacy editor language and write paths, and names its own insert request where the legacy declaration named Studio's insertDocuments writer", () => {
    expect(legacyDeclaration.connection.connectionString.paste.reader).toBe("pasteReader");
    expect(legacyDeclaration.editor.dialect).toBeNull();
    expect(engine?.editor.dialect).toEqual({
      name: "mongodb",
      offersColumnProfiling: true,
      offersCodeGeneration: true,
      offersCountQuery: true,
      requestFunctions: {
        table: "mongodbTable",
        select: "mongodbSelect",
        count: "mongodbCount",
        insert: "mongodbInsert",
      },
    });
    // The legacy declaration named Studio's document writer; the SQL writing has no such member since #3247, and the
    // package takes Studio's standard SQL writing by name. Generate Test Data's insertMany is the package's own request
    // function instead, so a MongoDB collection is offered Generate Test Data again.
    expect(legacyDeclaration.sqlWriting.insertDocuments).toBe("insertDocuments");
    expect(engine?.sqlWriting).toBe("standard");
    // The legacy declaration stated no language data, since Studio's module leg spoke mongo; the package states it,
    // named as that leg was, and the editor's language stays JSON, the tokenizer and completion table stated beside it.
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(engine?.statementLanguageData?.name).toBe(legacyDeclaration.agent.statementLanguage);
    const { tokenizerData, completionData, ...drawn } = engine?.editor.language ?? {};
    // The legacy language states whether it is a console, a member gone since a language is a console exactly where it
    // states console data (#3252), so the comparison is with the legacy language less that member.
    const { console: legacyConsole, ...legacyLanguage } = legacyDeclaration.editor.language;
    expect(legacyConsole).toBe(false);
    expect(drawn).toEqual(legacyLanguage as never);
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
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    if (stated === undefined) throw new Error("The manifest states no grants.");
    // The language is stated as data, so its digest is the repository's key command's over the data, where the legacy
    // row's was null; no legacy reason named a file of Studio's or a document, so every reason is the row's, and the
    // digest's own reason names the package's readers.
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    const digests = engineDigests(engine as NonNullable<typeof engine>);
    // The field's class and its reason came with its declaration (#3309).
    expect(stated.grants).toEqual({
      ...legacyRow.grants,
      ...digests,
      metadataEndpoint: false,
      connectionFieldClasses: [{ field: "authSource", class: "identity" }],
    } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    expect(stated.grants.languageSha256).toMatch(/^[0-9a-f]{64}$/);
    const {
      languageSha256: languageReason,
      connectionFieldClasses: classWhy,
      ...rowReasons
    } = stated.reasons as Record<string, string>;
    expect(rowReasons).toEqual(legacyRow.reasons);
    expect(classWhy).toContain("before MongoDB declared it for itself");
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
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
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
    expect(engine?.connection.connectionString?.paste).toEqual({
      reader: "pasteReader",
      formats: ["mongodb://"],
      claims: ["mongodb://", "mongodb+srv://"],
    });
    // The default port is the one the connection declares and the legacy capabilities answered, which the dialog
    // fills where a pasted text names no port.
    expect(engine?.connection.defaults).toEqual({ port: 27017 });
    expect(legacyCapabilities.capabilities.defaultPort).toBe(27017);
    // The connection string is still accepted whole, and the dialog still offers it.
    expect(engine?.connection.fields).toContain("connectionString");
    expect(engine?.connection.connectionString?.dialogOffersUri).toBe(true);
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
