/**
 * The package's manifest, libredb-provider.json: PostgreSQL's declaration, its object model, its grants and the calls
 * its record serves, read as the SDK's validator reads it, the members a test below names held to the legacy register
 * row and capabilities it was composed from.
 *
 * The legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (704cd08d5), as Studio
 * held them: `legacy-register-row.json` is PostgreSQL's row of packages/grant-register/src/register.json, and
 * `legacy-implicit-commit.json` is the `implicitCommitStatements` the legacy provider's `getCapabilities()` answered.
 * The package imports nothing of Studio's core, so a test below that holds a member to its legacy text reads it from
 * those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  compileManifestValidator,
  composeObjectModel,
  type EngineGrant,
  type ProviderManifest,
  type SqlWritingFacts,
} from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import { grammarFromFacts } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { planStatement, renderPlan, summarisePlan } from "../../src/plan";
import { POSTGRES_OBJECT_MODEL } from "../../src/session";
import legacyImplicitCommit from "../fixtures/legacy-implicit-commit.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** The SQL writing facts the engine states: a record of its own, never Studio's standard SQL writing by name. */
function writingFacts(): SqlWritingFacts {
  const writing = engine?.sqlWriting;
  if (writing === undefined || writing === "standard")
    throw new Error("the manifest states no SQL writing facts of its own");
  return writing;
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

  test("a connection string is accepted, and a pasted postgres:// or postgresql:// URL is read by the package's reader on Studio's server", () => {
    expect(engine?.connection.connectionString?.paste).toEqual({
      reader: "pasteReader",
      formats: ["postgres://", "postgresql://"],
      claims: ["postgres://", "postgresql://"],
    });
    expect(engine?.connection.fields).toContain("connectionString");
    expect(engine?.connection.connectionString?.dialogOffersUri).toBeUndefined();
    expect(engine?.connection.connectionString?.scheme).toBe("postgres");
  });

  test("the manifest names the three plan functions, and the record's table serves each", () => {
    // The plan is asked beside a run, since an estimate never holds ANALYZE, and the agent's reading is costed: the
    // root's Total Cost covers the whole plan, and the engine preempts an overrun.
    expect(engine?.editor.plan).toEqual({ statement: "planStatement", render: "renderPlan", background: true });
    expect(engine?.agent?.overlay?.dialect?.planReading).toEqual({ summarise: "summarisePlan", costed: true });
    expect(record.functions?.postgres?.planStatement).toBe(planStatement);
    expect(record.functions?.postgres?.renderPlan).toBe(renderPlan);
    expect(record.functions?.postgres?.summarisePlan).toBe(summarisePlan);
  });

  test("a connection with no database reaches the whole server, as the connection states and the grants grant", () => {
    expect(engine?.connection.serverLevel).toEqual({ field: "database", label: "Database", labelPlural: "Databases" });
    expect(engine?.grants?.grants.serverLevelWithoutDatabase).toBe(true);
  });

  test("Studio writes the page as LIMIT and OFFSET, so run_read_query is served with PostgreSQL's read query forms", () => {
    expect(engine?.sqlText?.paging).toEqual({ clause: "limit-offset" });
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine), VALUES, TABLE, or EXPLAIN without ANALYZE",
    });
  });

  test("Generate Query is Studio's default form: no generators and no statement facts", () => {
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
    expect(writingFacts().export.typedLiteral).toBe("postgresLiteral");
    // The rest of the writing facts are the declaration's own shared functions.
    expect(writingFacts().escapeLiteral).toBe("literalStandard");
    expect(writingFacts().unescapeLiteral).toBe("unquoteStandard");
    expect(writingFacts().quoteIdentifier).toBe("identifierDoubleQuoted");
    expect(writingFacts().placeholder).toBe("placeholderDollar");
    // `X'...'` is a bit string here, not bytea, with no cast between the two: measured on 18.4, `SELECT
    // pg_typeof(X'0102')` answers `bit` and `SELECT X'0102'::bytea` is `ERROR: cannot cast type bit to bytea`. The
    // plain hex-input literal survives `standard_conforming_strings` off: `SELECT length('\x0102deadbeef'::bytea)`
    // still answers 6.
    expect(writingFacts().export.binaryLiteral).toBe("binaryPgBytea");
  });

  test("the capability answers the legacy provider gave are stated as data: the refresh pattern, Create Table, inline edit and test data", () => {
    // `schemaRefreshPattern` of the legacy base provider and `getCapabilities()` of PostgresProvider at 704cd08d5, with
    // the Create Table grammar of src/lib/db/providers/sql/postgres-create-table.ts and its `maxIdentifierBytes: 63`,
    // NAMEDATALEN-1, the bytes PostgreSQL truncates a longer name to with only a NOTICE.
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE)\\b", flags: "i" });
    expect(writingFacts().forms).toEqual({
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
    // The legacy answer states no exception as an empty list, which the manifest leaves out, its only spelling of none
    // (#3252), so the comparison is with the legacy answer less that member.
    expect(legacyImplicitCommit).toEqual({ statements: ["END", "PREPARE TRANSACTION"], exceptions: [] });
    expect(engine?.editor.implicitCommit).toStrictEqual({ statements: legacyImplicitCommit.statements });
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
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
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

  test("the grants equal the legacy register row, its reasons but serverLevelWithoutDatabase's byte for byte", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants).toEqual({
      ...legacyRow.grants,
      ...engineDigests(engine as NonNullable<typeof engine>),
      metadataEndpoint: false,
    } as never);
    // The legacy row's reason for the server-level grant named the legacy provider's code; the package states none, and
    // the session's docblock and tests hold what the grant reads (src/session.ts, `NO_DATABASE_CHOSEN`). The other two
    // are its own.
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

  test("a relative that refuses the JSON explain grammar says the Explain panel draws the form its server accepts", () => {
    expect(manifest.engines[0]?.editor.explainFormatAlternatives).toEqual(["postgres-text-analyze", "postgres-text"]);
    for (const product of ["CockroachDB", "Materialize"]) {
      const notes = manifest.compatibility.find((entry) => entry.product === product)?.notes?.join(" ") ?? "";
      expect(notes).toContain("The Explain panel works");
      expect(notes).not.toContain("The Explain panel shows");
    }
  });
});
