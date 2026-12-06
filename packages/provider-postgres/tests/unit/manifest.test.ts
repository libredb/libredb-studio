/**
 * The package's manifest, libredb-provider.json: PostgreSQL's declaration, its object model, its grants and the calls
 * its record serves, read as the SDK's validator reads it and held to the legacy declaration, register row and
 * capabilities it was composed from.
 *
 * The legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (704cd08d5), as Studio
 * held them: `legacy-declaration.json` is src/lib/db/engine-declarations/postgres.json, `legacy-register-row.json` is
 * PostgreSQL's row of packages/grant-register/src/register.json, and `legacy-implicit-commit.json` is the
 * `implicitCommitStatements` the legacy provider's `getCapabilities()` answered. The package imports nothing of
 * Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { grammarFromFacts } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { POSTGRES_OBJECT_MODEL } from "../../src/session";
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyImplicitCommit from "../fixtures/legacy-implicit-commit.json" with { type: "json" };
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
  test("the manifest validates with the SDK's validator for the one engine postgres", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["postgres"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine entry equals PostgreSQL's legacy declaration but the rows this package states as data", () => {
    // Each difference is a row the move states as data in place of a function Studio held under the engine's id, or a
    // fact it cannot serve: the paste's claims for the package's own paste reader and its formats naming
    // postgresql:// beside postgres://, with no URL TLS reader, the completion quoting stated as data in place of its
    // two functions, the INSERT export's typed literal the package's own (src/sql-writing.ts), a connection with no
    // database opening the maintenance database rather
    // than reaching the whole server (gap postgres/serverLevelCatalogs); the host paging and the read query forms that
    // serve run_read_query, the schema refresh pattern, the implicit commit lists and the writing forms the legacy
    // provider answered in code, and the explain grammars it measured at connect, which a session now states among the
    // formats the manifest declares; the object model, the grants and the presentation it stated in code and in the
    // register; and the container discovery Studio's CapRover discovery held in its own tables. The connection string
    // joins the fields: the legacy provider read it off the whole connection, and the host hands a package only the
    // fields its declaration names.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/connectionString/paste/claims (added)",
      "/connection/connectionString/paste/formats",
      "/connection/connectionString/urlTls",
      "/connection/fields",
      "/connection/serverLevelWithoutDatabase",
      "/discovery (added)",
      "/editor/explainFormatAlternatives (added)",
      "/editor/implicitCommit (added)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/sqlText/completion/formatSegment",
      "/sqlText/completion/readQuotedQualifier",
      "/sqlText/paging (added)",
      "/sqlText/readQueryForms (added)",
      "/sqlWriting/export/typedLiteral",
      "/sqlWriting/forms (added)",
    ]);
  });

  test("a connection string is accepted, and a pasted postgres:// or postgresql:// URL is read by the package's reader on Studio's server", () => {
    expect(engine?.connection.connectionString.urlTls).toBeNull();
    expect(engine?.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["postgres://", "postgresql://"],
      claims: ["postgres://", "postgresql://"],
    });
    expect(engine?.connection.connectionString.accepted).toBe(true);
    expect(engine?.connection.connectionString.dialogOffersUri).toBe(false);
    expect(engine?.connection.connectionString.scheme).toBe("postgres");
  });

  test("a connection with no database opens one database, so neither the connection nor the grants reach the whole server", () => {
    expect(engine?.connection.serverLevelWithoutDatabase).toBe(false);
    expect(engine?.grants?.grants.serverLevelWithoutDatabase).toBe(false);
  });

  test("Studio writes the page as LIMIT and OFFSET, so run_read_query is served with PostgreSQL's read query forms", () => {
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset", unpagedEndings: [] });
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine), VALUES, TABLE, or EXPLAIN without ANALYZE",
    });
  });

  test("Generate Query is Studio's default form: no generators and no statement facts", () => {
    expect(engine?.sqlGenerators).toBeNull();
    expect(engine).not.toHaveProperty("sqlStatements");
  });

  test("completions state quote_ident's rule and the quoted qualifier reading as data, and the export's typed literal is the package's own", () => {
    // POSTGRES_FORMAT_SEGMENT and POSTGRES_READ_QUOTED_QUALIFIER in src/lib/db/providers/sql/postgres-sql-grammar.ts at
    // 704cd08d5, as data: bare only when lower case and no keyword but an unreserved one (its QUOTED_KEYWORDS, from
    // PostgreSQL 18's kwlist.h), and a qualifier read back from double quotes.
    const legacyQuotedWords = readFileSync(
      Bun.resolveSync("../fixtures/legacy-quoted-words.txt", import.meta.dir),
      "utf8",
    )
      .split(/\s+/)
      .filter((word) => word !== "");
    expect(engine?.sqlText?.completion).toEqual({
      formatSegment: { quote: '"', bareName: "^[a-z_][a-z0-9_]*$", quotedWords: legacyQuotedWords },
      readQuotedQualifier: { quote: '"' },
    });
    expect(engine?.sqlWriting?.export.typedLiteral).toBe("postgresLiteral");
    // The rest of the writing facts are the declaration's own shared functions.
    expect(engine?.sqlWriting?.escapeLiteral).toBe("literalStandard");
    expect(engine?.sqlWriting?.unescapeLiteral).toBe("unquoteStandard");
    expect(engine?.sqlWriting?.quoteIdentifier).toBe("identifierDoubleQuoted");
    expect(engine?.sqlWriting?.placeholder).toBe("placeholderDollar");
    expect(engine?.sqlWriting?.export.binaryLiteral).toBe("binaryPgBytea");
  });

  test("the capability answers the legacy provider gave are stated as data: the refresh pattern, Create Table, inline edit and test data", () => {
    // `schemaRefreshPattern` of the legacy base provider and `getCapabilities()` of PostgresProvider at 704cd08d5, with
    // the Create Table grammar of src/lib/db/providers/sql/postgres-create-table.ts and its `maxIdentifierBytes: 63`,
    // NAMEDATALEN-1, the bytes PostgreSQL truncates a longer name to with only a NOTICE.
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE)\\b", flags: "i" });
    expect(engine?.sqlWriting?.forms).toEqual({
      createTable: {
        autoIncrement: { clause: "INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY", sequence: false },
        columnConstraints: true,
        keyType: "INTEGER",
        types: [
          "VARCHAR(255)",
          "TEXT",
          "INTEGER",
          "BIGINT",
          "BOOLEAN",
          "TIMESTAMP",
          "DATE",
          "JSONB",
          "UUID",
          "DECIMAL(10,2)",
        ],
        maxIdentifierBytes: 63,
      },
      inlineRowEdit: "offered",
      testData: "offered",
    });
    expect(engine?.connection.defaults).toEqual({ port: 5432 });
  });

  test("the editor states PostgreSQL's implicit commit statements", () => {
    // The two statements that end a transaction on PostgreSQL, which the legacy provider answered in code, stated in the
    // member MySQL's move added to the schema, so SANDBOX refuses them.
    expect(legacyImplicitCommit).toEqual({ statements: ["END", "PREPARE TRANSACTION"], exceptions: [] });
    expect(engine?.editor.implicitCommit).toEqual(legacyImplicitCommit);
  });

  test("the editor states the JSON explain format, the explain that executes under ANALYZE and the four fence aliases", () => {
    expect(engine?.editor.explainFormat).toBe("postgres-json");
    expect(engine?.editor.fenceAliases).toEqual(["postgresql", "pgsql", "psql", "plpgsql"]);
    expect(engine?.editor.commitKeyword).toBe("COMMIT");
    expect(engine?.sqlText?.grammar.explainExecutesWithAnalyze).toBe(true);
  });

  test("the grammar reads dollar tags and nesting comments, and confirms a DO block", () => {
    const grammar = grammarFromFacts(engine?.sqlText?.grammar as Parameters<typeof grammarFromFacts>[0]);
    expect(engine?.sqlText?.grammar.dollarTags).toBe(true);
    expect(engine?.sqlText?.grammar.blockComment).toBe("nesting");
    expect(grammar.confirmCodeForms).toContainEqual(["DO", "LANGUAGE"]);
    expect(engine?.sqlText?.redaction).toEqual({ kind: "sql", nameQuote: '"' });
  });

  test("the object model is the one the session's tree reads: one Schema level and the seven kinds", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(POSTGRES_OBJECT_MODEL.containerLevels as never);
    expect(objects.containerPathShapes).toBe(POSTGRES_OBJECT_MODEL.containerPathShapes);
    expect(
      objects.objectKinds.map((kind) => [
        kind.id,
        kind.role,
        kind.label,
        kind.labelPlural,
        kind.hasSource,
        kind.sourceLanguage,
        kind.attachedTo,
        kind.acceptsRowWrites,
        kind.acceptsSourceEdits,
        kind.hasColumns,
      ]),
    ).toEqual(
      POSTGRES_OBJECT_MODEL.objectKinds.map((kind) => [
        kind.id,
        kind.role,
        kind.label,
        kind.labelPlural,
        kind.hasSource === true,
        kind.sourceLanguage ?? null,
        kind.attachedTo ?? null,
        kind.acceptsRowWrites === true,
        kind.acceptsSourceEdits === true,
        kind.hasColumns === true,
      ]),
    );
    expect(objects.declaresForeignKeys).toBe(true);
  });

  test("the grants equal the legacy register row but serverLevelWithoutDatabase, its reasons byte for byte", () => {
    const { serverLevelWithoutDatabase: legacyServerLevel, ...legacyGrants } = legacyRow.grants;
    const { serverLevelWithoutDatabase, ...grants } = engine?.grants?.grants ?? {};
    expect(legacyServerLevel).toBe(true);
    expect(serverLevelWithoutDatabase).toBe(false);
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(grants).toEqual({ ...legacyGrants, metadataEndpoint: false } as never);
    // The legacy row's reason for the server-level grant leaves with the grant; the other two are its own.
    const legacyReasons = Object.fromEntries(
      Object.entries(legacyRow.reasons).filter(([grant]) => grant !== "serverLevelWithoutDatabase"),
    );
    expect(engine?.grants?.reasons).toEqual(legacyReasons as never);
  });

  test("the presentation states the legacy labels, the elephant mark and the blue colour", () => {
    expect(engine?.presentation?.color).toBe("hue-blue");
    expect(engine?.presentation?.labels).toMatchObject({
      reindexGlobalLabel: "Run Reindex",
      reindexGlobalTitle: "Rebuild Indexes",
      reindexGlobalDesc: "Runs REINDEX DATABASE, reconstructing every index in the database.",
      slowQueriesEmptyState: "Enable pg_stat_statements extension to see query stats.",
    });
    // PostgreSQLIcon of src/components/icons/db-icons.tsx at 704cd08d5, shape by shape.
    expect(engine?.presentation?.icon?.shapes).toEqual([
      {
        path: {
          d: "M12 2C7.58 2 4 5.58 4 10c0 2.05.78 3.92 2.05 5.33C5.38 16.46 5 18.15 5 20c0 .55.45 1 1 1h1c.55 0 1-.3 1.2-.75l.8-1.75c.9.32 1.95.5 3 .5s2.1-.18 3-.5l.8 1.75c.2.45.65.75 1.2.75h1c.55 0 1-.45 1-1 0-1.85-.38-3.54-1.05-4.67A7.97 7.97 0 0020 10c0-4.42-3.58-8-8-8z",
        },
      },
      { circle: { cx: 9.5, cy: 9.5, r: 1, fill: "currentColor", stroke: "none" } },
      { path: { d: "M14 13c-1 1-3 1-4 0" } },
      { path: { d: "M15.5 7.5c.5-1 2-1.5 3-.5" } },
      { path: { d: "M8.5 7.5c-.5-1-2-1.5-3-.5" } },
    ]);
  });

  test("the calls offer execute with params and readOnly, cancel, the end of a scope, transactions, the tree, the source, the edit, maintenance runs, the panels, pool statistics and the Test Connection check", () => {
    // No `offset`: Studio writes the page (`sqlText.paging`), so the session never applies one, and a non-zero offset
    // reaching it would answer the first rows as the page that offset names.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["params", "readOnly"] },
        cancel: "offered",
        endScope: "offered",
        transaction: "offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered", edit: "offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "offered" },
      testConnection: { check: "offered" },
    });
    const panels = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([panel]) => panel);
    expect(panels).toEqual([
      "overview",
      "performance",
      "slowQueries",
      "activeSessions",
      "tables",
      "indexes",
      "storage",
    ]);
    expect(engine?.facets.maintenance).toEqual(["vacuum", "analyze", "reindex", "kill"]);
  });

  test("the compatibility names PostgreSQL first and then its eleven wire-compatible relatives, each note within its bound", () => {
    // The engine's own product carries its display name; every other product is a relative, one for each
    // `via: "postgres"` row of src/lib/db/compatibility.ts at 704cd08d5, its probed version and its caveats condensed.
    expect(manifest.compatibility.map(({ product }) => product)).toEqual([
      "PostgreSQL",
      "Citus",
      "CockroachDB",
      "Materialize",
      "RisingWave",
      "OrioleDB",
      "TimescaleDB",
      "YugabyteDB",
      "Apache Cloudberry (incubating)",
      "AlloyDB Omni",
      "ParadeDB",
      "Percona Distribution for PostgreSQL",
    ]);
    expect(manifest.compatibility[0]).toEqual({
      engine: "postgres",
      product: "PostgreSQL",
      versions: { kind: "list", list: ["18.4"] },
      tested: [{ version: "18.4" }],
      notes: [
        "PostgreSQL, the postgres:18 image Studio's database-compose.yml names, measured at 18.4 (Debian 18.4-1.pgdg13+1).",
      ],
    });
    for (const entry of manifest.compatibility) {
      expect(entry.engine).toBe("postgres");
      expect(entry.notes?.length ?? 0).toBeLessThanOrEqual(8);
      for (const note of entry.notes ?? []) expect(note.length).toBeLessThanOrEqual(300);
    }
  });
});
