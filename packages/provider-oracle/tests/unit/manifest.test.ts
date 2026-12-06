/**
 * The package's manifest, libredb-provider.json: Oracle's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration and register row it was
 * composed from.
 *
 * The legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (06446c4c0), as Studio
 * held them: `legacy-declaration.json` is src/lib/db/engine-declarations/oracle.json, `legacy-register-row.json` is
 * Oracle's row of packages/grant-register/src/register.json, and `legacy-implicit-commit.json` holds the two lists the
 * legacy provider's `getCapabilities()` answered SANDBOX with (`ORACLE_IMPLICIT_COMMIT_STATEMENTS` and
 * `ORACLE_IMPLICIT_COMMIT_EXCEPTIONS` of src/lib/db/providers/sql/oracle/index.ts). The package imports nothing of
 * Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { ORACLE_OBJECT_MODEL } from "../../src/session";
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
  test("the manifest validates with the SDK's validator for the one engine oracle", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["oracle"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine entry equals Oracle's legacy declaration but the rows this package states as data", () => {
    // Each difference is a row the move states as data in place of a function Studio held under the engine's id: the
    // paste as a URL form, the completion quoting as data (an answer change: the legacy declaration stated none), the
    // temporal literal as data, the package's own bound edit and typed literal in place of the column
    // writers, the bare drops and three migration functions of its own, Studio's default generators, the statement
    // facts that quote every name and bound Generate Query with FETCH FIRST, and the schema refresh pattern and the
    // writing forms the legacy provider answered in code; and the object model, the grants and the presentation it
    // stated in code and in the register. The connection string joins the fields: the legacy provider read it off the whole connection, and the
    // host hands a package only the fields its declaration names.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/connectionString/paste/reader",
      "/connection/connectionString/paste/urlForm (added)",
      "/connection/fields",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/implicitCommit (added)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/migrationDdl/addColumn",
      "/migrationDdl/columnDef",
      "/migrationDdl/dropForeignKey",
      "/migrationDdl/dropIndex",
      "/migrationDdl/dropTable",
      "/migrationDdl/modifyColumn",
      "/objects (added)",
      "/presentation (added)",
      "/sqlGenerators",
      "/sqlStatements (added)",
      "/sqlText/completion/formatSegment",
      "/sqlText/completion/readQuotedQualifier",
      "/sqlText/readQueryForms (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/sqlWriting/export/columnWriters",
      "/sqlWriting/export/typedLiteral",
      "/sqlWriting/forms (added)",
      "/sqlWriting/inlineEdit/boundEdit",
      "/sqlWriting/temporalLiteral",
    ]);
  });

  test("completions quote a name that is not upper case or that Oracle reserves, and read a quoted qualifier back", () => {
    // Oracle folds a bare name to upper case and reads a nonquoted identifier as a letter then letters, digits, _, $ and
    // #; the words are the Oracle SQL Reserved Words of the Oracle Database SQL Language Reference, COLUMN_VALUE and
    // NESTED_TABLE_ID among them.
    const completion = engine?.sqlText?.completion;
    expect(completion?.readQuotedQualifier).toEqual({ quote: '"' });
    const formatSegment = completion?.formatSegment;
    if (formatSegment === null || typeof formatSegment !== "object") throw new Error("no completion quoting stated");
    expect(formatSegment.quote).toBe('"');
    expect(formatSegment.bareName).toBe("^[A-Z][A-Z0-9_$#]*$");
    expect(formatSegment.quotedWords).toHaveLength(110);
    for (const word of ["SELECT", "USER", "ORDER", "ROWNUM", "SYSDATE", "VARCHAR2"]) {
      expect(formatSegment.quotedWords).toContain(word);
    }
    for (const word of formatSegment.quotedWords)
      expect([word, /^[A-Z][A-Z0-9_$#]*$/.test(word)]).toEqual([word, true]);
  });

  test("the editor states Oracle's implicit commit statements", () => {
    // The legacy provider answered SANDBOX with the eighteen statements Oracle commits around and the two ALTER forms
    // that commit nothing; the manifest states them under `editor.implicitCommit`, the SDK member MySQL's move added.
    expect(legacyImplicitCommit.statements).toHaveLength(18);
    expect(legacyImplicitCommit.exceptions).toEqual(["ALTER SESSION", "ALTER SYSTEM"]);
    expect(engine?.editor.implicitCommit).toEqual(legacyImplicitCommit);
  });

  test("a pasted oracle:// URL fills the host, the port, the user and the database, and no TLS mode", () => {
    expect(engine?.connection.connectionString.urlTls).toBeNull();
    expect(engine?.connection.connectionString.paste).toEqual({
      reader: null,
      catchAll: false,
      formats: ["oracle://"],
      urlForm: {
        schemes: [{ scheme: "oracle", defaultPort: 1521, tls: null }],
        user: true,
        database: true,
        queryParameter: null,
      },
    });
    expect(engine?.connection.connectionString.accepted).toBe(true);
    expect(engine?.connection.connectionString.dialogOffersUri).toBe(false);
  });

  test("the connection string the declaration accepts is one of its fields, the legacy declaration's fields and it", () => {
    // The host hands a package only its declared fields, so an Easy Connect or TNS string set on a connection reaches
    // the session (`readEndpoint`, `connectString`) only as a declared field. The dialog offers no URI mode for it.
    expect(legacyDeclaration.connection.fields).toEqual([
      "host",
      "port",
      "user",
      "password",
      "database",
      "serviceName",
    ]);
    expect(engine?.connection.fields).toEqual([
      "host",
      "port",
      "user",
      "password",
      "database",
      "connectionString",
      "serviceName",
    ]);
  });

  test("Generate Query quotes every name and bounds its rows with FETCH FIRST, with no terminator, under Studio's default generators", () => {
    expect(engine?.sqlStatements).toEqual({
      identifierQuoting: "double-always",
      terminator: "none",
      previewTimeWindow: null,
      writtenIn: null,
      selectRowBound: "fetch-first",
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    });
    expect(engine?.sqlGenerators).toBeNull();
  });

  test("the writing states its temporal literal as data, names no column writers, and its bound edit and typed literal are the package's own", () => {
    // ORACLE_TEMPORAL_LITERAL at 06446c4c0, the legacy function the declaration named here, as the templates Studio
    // fills with a date or timestamp text of its ISO shape.
    expect(engine?.sqlWriting?.temporalLiteral).toEqual({
      date: "TO_DATE('{text}', 'YYYY-MM-DD')",
      timestamp: "TO_TIMESTAMP('{text}', 'YYYY-MM-DD HH24:MI:SS')",
    });
    expect(engine?.sqlWriting?.inlineEdit.boundEdit).toBe("oracleBoundEdit");
    expect(engine?.sqlWriting?.export.columnWriters).toBeNull();
    expect(engine?.sqlWriting?.export.typedLiteral).toBe("oracleLiteral");
    // The rest of the writing facts are the declaration's own, every one a shared function.
    expect(engine?.sqlWriting?.escapeLiteral).toBe("literalStandard");
    expect(engine?.sqlWriting?.unescapeLiteral).toBe("unquoteStandard");
    expect(engine?.sqlWriting?.quoteIdentifier).toBe("identifierDoubleQuoted");
    expect(engine?.sqlWriting?.placeholder).toBe("placeholderColon");
    expect(engine?.sqlWriting?.export.binaryLiteral).toBe("binaryHexToRaw");
  });

  test("the migration writes the bare drops, and the column definition, an added column and a changed column with the package's own functions", () => {
    const ddl = engine?.migrationDdl;
    if (ddl?.tableDdl !== "written") throw new Error("The manifest writes no table DDL.");
    expect(ddl.dropIndex).toBe("dropIndexBare");
    expect(ddl.dropForeignKey).toBe("dropForeignKeyBare");
    expect(ddl.dropTable).toBe("dropTableBare");
    // The legacy writers' statements, ported into src/migration-ddl.ts, which Studio's server calls.
    expect(ddl.columnDef).toBe("oracleColumnDef");
    expect(ddl.addColumn).toBe("oracleAddColumn");
    expect(ddl.modifyColumn).toBe("oracleModifyColumn");
    expect(ddl.reasons).toEqual([]);
    // The slots the shared functions write as Oracle takes them stay the declaration's.
    expect(ddl.transactionWrapper).toBeNull();
    expect(ddl.createIndex).toBe("createIndexStandard");
    expect(ddl.addForeignKey).toBe("addForeignKeyStandard");
    expect(ddl.dropColumn).toBe("dropColumnStandard");
  });

  test("the capability answers the legacy provider gave are stated as data: the refresh pattern, Create Table, inline edit and test data", () => {
    // `schemaRefreshPattern` of the legacy base provider and `getCapabilities()` of OracleProvider at 06446c4c0, with
    // the Create Table grammar of src/lib/db/providers/sql/oracle-create-table.ts.
    expect(engine?.editor.schemaRefresh).toEqual({ source: "(CREATE|DROP|ALTER|TRUNCATE)\\b", flags: "i" });
    expect(engine?.sqlWriting?.forms).toEqual({
      createTable: {
        autoIncrement: { clause: "NUMBER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY", sequence: false },
        columnConstraints: true,
        keyType: "INTEGER",
        types: [
          "VARCHAR2(255)",
          "CLOB",
          "INTEGER",
          "NUMBER(19)",
          "NUMBER(1)",
          "TIMESTAMP",
          "DATE",
          "RAW(16)",
          "NUMBER(10,2)",
        ],
      },
      inlineRowEdit: "offered",
      testData: "offered",
    });
    expect(engine?.connection.defaults).toEqual({ port: 1521 });
  });

  test("Oracle states the read query forms run_read_query served it by", () => {
    // Byte-equal to the legacy row of src/lib/sql/read-query-forms.ts at 06446c4c0. Studio writes no page for Oracle,
    // which has no LIMIT (ORA-03047): its session pages with OFFSET ... FETCH itself, so the paging words and the row
    // limiting clause are the session's own.
    expect(engine?.sqlText).not.toHaveProperty("paging");
    expect(engine?.sqlText?.readQueryForms).toEqual({
      statements: "a SELECT (a WITH is fine)",
      sessionPaging: {
        paging: "ORDER BY ... OFFSET m ROWS FETCH NEXT n ROWS ONLY",
        pagesWithOffset: true,
        rowLimit: { own: "FETCH FIRST, OFFSET ... FETCH or ROWNUM", add: "FETCH FIRST n ROWS ONLY" },
      },
    });
  });

  test("the object model is the one the session's tree reads: one schema level and the nine kinds", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(ORACLE_OBJECT_MODEL.containerLevels as never);
    expect(objects.containerPathShapes).toBe(ORACLE_OBJECT_MODEL.containerPathShapes);
    expect(
      objects.objectKinds.map((kind) => [
        kind.id,
        kind.role,
        kind.label,
        kind.labelPlural,
        kind.hasSource,
        kind.sourceLanguage,
        kind.attachedTo,
        kind.childKinds,
        kind.acceptsRowWrites,
        kind.hasColumns,
      ]),
    ).toEqual(
      ORACLE_OBJECT_MODEL.objectKinds.map((kind) => [
        kind.id,
        kind.role,
        kind.label,
        kind.labelPlural,
        kind.hasSource === true,
        kind.sourceLanguage ?? null,
        kind.attachedTo ?? null,
        [...(kind.childKinds ?? [])],
        kind.acceptsRowWrites === true,
        kind.hasColumns === true,
      ]),
    );
    expect(objects.declaresForeignKeys).toBe(true);
  });

  test("the grants equal the legacy register row, its reasons byte for byte", () => {
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(engine?.grants?.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false } as never);
    expect(engine?.grants?.reasons).toEqual(legacyRow.reasons as never);
  });

  test("the presentation states the legacy labels, the Oracle mark and the red colour", () => {
    expect(engine?.presentation?.color).toBe("hue-red");
    expect(engine?.presentation?.labels).toMatchObject({
      analyzeAction: "Gather Statistics",
      vacuumAction: "Rebuild Indexes",
      vacuumActionOperation: "optimize",
      analyzeGlobalLabel: "Gather Stats",
      slowQueriesEmptyState: "Query stats come from V$SQL, which this user needs SELECT on to read.",
    });
    // OracleIcon of src/components/icons/db-icons.tsx at 06446c4c0, shape by shape.
    expect(engine?.presentation?.icon?.shapes).toEqual([
      { ellipse: { cx: 12, cy: 12, rx: 9, ry: 5 } },
      { path: { d: "M12 7v10" } },
      { path: { d: "M7.5 9v6" } },
      { path: { d: "M16.5 9v6" } },
    ]);
  });

  test("the calls offer execute with params, offset and readOnly, cancel, transactions, the tree, the source, maintenance runs, the panels and pool statistics, and no end of a scope", () => {
    // No end of a scope: the legacy provider ended no transaction a run's statement left open
    // (`endOpenQueryTransaction` absent), and the session's one transaction is the transaction facet's, which a run's
    // end must never roll back.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["params", "offset", "readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "offered" },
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
    expect(engine?.facets.maintenance).toEqual(["analyze", "optimize", "kill"]);
  });

  test("the compatibility names one product, Oracle, at the release the legacy provider was measured on", () => {
    // The engine's own product carries its display name: Studio reads a compatibility row naming any other product as a
    // wire-compatible relative of the engine, and Oracle has none.
    expect(manifest.compatibility.map(({ product }) => product)).toEqual([manifest.engines[0].displayName]);
    expect(manifest.compatibility).toEqual([
      {
        engine: "oracle",
        product: "Oracle",
        versions: { kind: "list", list: ["23.26.3.0.0"] },
        tested: [{ version: "23.26.3.0.0" }],
        notes: [
          "Oracle AI Database 26ai Free (the gvenzl/oracle-free image), measured at 23.26.3.0.0 through node-oracledb 26.0.0 in Thin mode.",
        ],
      },
    ]);
  });
});
