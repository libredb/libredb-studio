/**
 * The package's manifest, libredb-provider.json: libSQL's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration and register row it was
 * composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (e840ad020), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/libsql.json, and
 * `legacy-register-row.json` is libSQL's row of packages/grant-register/src/register.json. The package imports nothing
 * of Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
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
  test("the manifest validates with the SDK's validator for the one engine libsql", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["libsql"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a member a capability item made data, or the move's own: the paste's URL form in place of the
    // legacy reader (LP-15), Studio's shared migration forms and libSQL's declines in place of its own functions
    // (LP-10), host paging (LP-05), the read query forms of run_read_query (LP-08), the schema refresh pattern and the writing forms (LP-06), and the object model,
    // the grants and the presentation the legacy provider stated in code and in the register, and the declared fields
    // every declaration gained after the move.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/connectionString/paste/reader",
      "/connection/connectionString/paste/urlForm (added)",
      "/connection/declaredFields (added)",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/migrationDdl/addColumn",
      "/migrationDdl/addForeignKey",
      "/migrationDdl/columnDef",
      "/migrationDdl/createIndex",
      "/migrationDdl/createTable/foreignKey",
      "/migrationDdl/createTable/primaryKey",
      "/migrationDdl/dropColumn",
      "/migrationDdl/dropForeignKey",
      "/migrationDdl/dropIndex",
      "/migrationDdl/dropTable",
      "/migrationDdl/modifyColumn",
      "/objects (added)",
      "/presentation (added)",
      "/sqlText/paging (added)",
      "/sqlText/readQueryForms (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/sqlWriting/forms (added)",
    ]);
  });

  test("a pasted libsql:// URL fills the form as the legacy reader did: port 443, the authToken parameter or the URL's password, and TLS required", () => {
    expect(engine?.connection.connectionString.paste).toEqual({
      reader: null,
      catchAll: false,
      formats: ["libsql://"],
      urlForm: {
        schemes: [{ scheme: "libsql", defaultPort: 443, tls: "require" }],
        user: false,
        database: false,
        queryParameter: "authToken",
      },
    });
  });

  test("the migration writes libSQL's four declines and the key inside CREATE TABLE", () => {
    // The legacy golden's lines (tests/unit/db/migration-ddl/golden/libsql.txt at e840ad020), each fill named.
    expect(engine?.migrationDdl).toMatchObject({
      createTable: {
        kind: "written",
        primaryKey: "createTablePrimaryKeyStandard",
        foreignKey: "createTableForeignKeyInside",
      },
      addForeignKey: {
        decline:
          "-- libSQL: Cannot add a foreign key on {column}. SQLite declares one only in CREATE TABLE; recreate the table and copy the rows.",
      },
      dropForeignKey: { decline: "-- libSQL: Cannot drop a foreign key directly. Requires table recreation." },
      modifyColumn: {
        decline:
          '-- libSQL: Cannot alter column "{name}". SQLite cannot retype a column; recreate the table and copy the rows.',
      },
      dropColumn: "dropColumnStandard",
      reasons: [
        "SQLite cannot retype a column; recreate the table and copy the rows.",
        "SQLite declares one only in CREATE TABLE; recreate the table and copy the rows.",
        "Requires table recreation.",
      ],
    });
  });

  test("the capability answers the legacy provider gave are stated as data: the page, the refresh pattern, Create Table, inline edit and test data", () => {
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset", unpagedEndings: [] });
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE|REINDEX)\\b", flags: "i" });
    expect(engine?.sqlWriting?.forms).toEqual({
      // SQLite's grammar, which libSQL embeds: the legacy provider returned SQLite's object by import.
      createTable: {
        autoIncrement: { clause: "INTEGER PRIMARY KEY AUTOINCREMENT", sequence: false },
        columnConstraints: true,
        keyType: "INTEGER",
        types: ["TEXT", "INTEGER", "REAL", "BLOB", "NUMERIC"],
      },
      inlineRowEdit: "offered",
      testData: "offered",
    });
    expect(engine?.editor.explainFormat).toBe("sqlite-queryplan");
    expect(engine?.connection.defaults).toEqual({ port: 8080 });
  });

  test("run_read_query names the statements the legacy row named, beside the limit-offset paging Studio writes", () => {
    // READ_QUERY_FORMS' libsql row in src/lib/sql/read-query-forms.ts at e840ad020: these statements, LIMIT n OFFSET m,
    // pagesWithOffset true; the paging words and the offset come from the clause Studio writes (composeReadQueryForms).
    expect(engine?.sqlText?.readQueryForms).toEqual({ statements: "a SELECT (a WITH is fine), VALUES, or EXPLAIN" });
    expect(engine?.sqlText?.paging?.clause).toBe("limit-offset");
  });

  test("the column profile is offered as the legacy record offered it: the query language is SQL, the console execute serves the editor's session and no SQL generator forms are stated", () => {
    // Studio offers a package engine the column profile exactly where these three hold (`packageProfileOffer` in
    // src/lib/db/server-catalog-compose.ts at e840ad020); every legacy record offered it.
    expect(engine?.editor.language.queryLanguage).toBe("sql");
    expect(manifest.calls.console.execute).not.toHaveProperty("sessions");
    expect(engine?.sqlGenerators).toBeNull();
  });

  test("the object model states zero container levels and the four kinds, and that the engine declares foreign keys", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.objectKinds.map((kind) => [kind.id, kind.role, kind.attachedTo, kind.acceptsRowWrites])).toEqual([
      ["table", "relation", null, true],
      ["view", "relation", null, false],
      ["index", "config", null, false],
      ["trigger", "attached", "table", false],
    ]);
    expect(objects.objectKinds.every((kind) => kind.hasSource && kind.sourceLanguage === "sql")).toBe(true);
    expect(objects.declaresForeignKeys).toBe(true);
  });

  test("the grants equal the legacy register row, with the reasons byte for byte but the statementRead doc path", () => {
    // The register gained connectionFieldClasses after the move, empty for an engine that declares no field of its own.
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engine?.grants?.grants).toEqual({
      ...legacyRow.grants,
      metadataEndpoint: false,
      connectionFieldClasses: [],
    } as never);
    const reasons = engine?.grants?.reasons as Record<string, string> | undefined;
    expect(reasons?.agentCredentialForm).toBe(legacyRow.reasons.agentCredentialForm);
    expect(reasons?.agentExecution).toBe(legacyRow.reasons.agentExecution);
    expect(reasons?.statementRead).toBe(
      legacyRow.reasons.statementRead.replace(
        "docs/providers/libsql.md section 3.6",
        'packages/provider-libsql/docs/libsql.md, "Agent mode and MCP"',
      ),
    );
    expect(Object.keys(reasons ?? {}).sort()).toEqual(Object.keys(legacyRow.reasons).sort());
  });

  test("the calls offer console execute with params and readOnly, the tree, the source, maintenance runs and the panels, and no cancel, transaction, key scan, preview or pool statistics", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["params", "readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual(["overview", "tables", "indexes", "storage"]);
    expect(engine?.facets.maintenance).toEqual(["reindex", "check"]);
  });

  test("the compatibility names one product, libSQL, tested on the sqld build Studio's compose file pins, with Turso Cloud in its notes", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "libsql",
        product: "libSQL",
        versions: { kind: "list", list: ["0.24.33"] },
        tested: [
          {
            version: "0.24.33",
            image: {
              repository: "ghcr.io/tursodatabase/libsql-server",
              digest: "sha256:f8ca0134cdded747793888e48591aece07647d9d598d3ac229aabfa93159ca88",
            },
          },
        ],
        notes: [
          "Turso Cloud serves the same Hrana protocol and is reached with a libsql:// URL and the database's token.",
        ],
      },
    ]);
  });
});
