import { DUCKDB_CREATE_TABLE } from "@/lib/db/providers/sql/duckdb/create-table";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** duckdb's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("duckdb"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["table/sql", "view/sql", "sequence/sql", "macro/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "prefixes",
  maintenanceSurface: { tabs: "analyze,vacuum", tree: "analyze+vacuum(vacuum)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: "no password field: a file opened by path has no principal",
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM c0.c1."Order""Items";',
  migrationColumnGrammar: ['ADD COLUMN "extra" integer;', 'DROP COLUMN "old";'],
  // Not an inheritance from the two SQLite ids but a measurement of its own: DuckDB
  // v1.5.5 accepts the table constraint and reports it back through
  // `duckdb_constraints()`, and answers the trailing ALTER with "Not implemented
  // Error: No support for that ALTER TABLE option yet!".
  foreignKeyGrammar: { distinguishingClause: "ALTER TABLE cannot add one yet;" },
  // The third answer, and DuckDB is the first id to need it: the PostgreSQL branch is
  // reached AND every statement it emits was measured running on v1.5.5 - `ALTER
  // COLUMN "a" TYPE BIGINT`, `SET NOT NULL`, `DROP NOT NULL`, `SET DEFAULT 1` and
  // `DROP DEFAULT` all answered OK. So this is not the silent inheritance #269 closed;
  // it is a measured decision that the shared arm is correct here, and the duckdb tests of
  // tests/unit/schema-diff/migration-generator.test.ts pin the DDL rather than a comment.
  modifiedColumn: "postgres-branch-measured",
  // Measured live via @duckdb/node-api 1.5.5-r.4 (DuckDB v1.5.5, in-process, no server
  // needed): `BEGIN;` opens a real transaction around DDL, so a `CREATE TABLE` issued
  // inside one is undone by `ROLLBACK;` and kept by `COMMIT;`. Both arms are EXECUTED in
  // the "generateMigrationSQL: duckdb" describe block of
  // tests/unit/schema-diff/migration-generator.test.ts, which is where that measurement is pinned; this key only
  // classifies it.
  transactionWrapper: "BEGIN;",
  // Five facts probed 2026-08-27 against DuckDB v1.5.5 through `@duckdb/node-api`,
  // and NOT inherited from either neighbour: the SQLite row's `[…]` reading is wrong
  // here (a list literal, not a name quote) and DuckDB's declaration states its own
  // facts even though the five values coincide. See the SQL grammar section of docs/providers/duckdb.md for the
  // statement behind each one.
  grammarCoverage: "established",
  // SQL, and the statement text IS what the editor sends: the provider extends
  // SQLBaseProvider and hands the text to `runAndReadAll`.
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/duckdb/objects.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/duckdb/index.ts"],
  createTable: DUCKDB_CREATE_TABLE,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "refused", "agent profile": "same" },
  // Declares profile composition unsupported (B111).
  agentDialect: {
    profileComposition: "unsupported",
    planEstimate: { kind: "prefix", prefix: "EXPLAIN (FORMAT JSON)" },
    planEstimateIsEditorStrategy: true,
    relationReadIsColumnRead: false,
    catalogReadMembers: [],
    declaredSchemaOfMain: null,
    statistics: "unsupported",
    catalogCapture: "unsupported",
  },
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "some",
  namedFunctions: {},
  connectionStringToggle: false,
  agentBoundaryFiles: [],
  driverErrorRow: null,
  opensLocalFile: true,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: {
    writeFile: async (path) => {
      const { createDuckdbFile } = await import("../mcp-fixtures");
      await createDuckdbFile(path, ["CREATE TABLE t (id INTEGER)"]);
    },
    refusal: null,
  },
  endsOpenQueryTransaction: true,
  // Its declaration lists TLS modes its provider never reads (backlog D494): emptying the list is a dialog change of
  // its own.
  declaredUnreadFields: ["ssl"],
  sshTunnelRefusal:
    "DuckDB opens a file on the Studio server, so there is no address for an SSH tunnel to forward to. Turn the tunnel off: edit the connection and save it again.",
  exportNonFinite: { NaN: "'NaN'", Infinity: "'Infinity'", "-Infinity": "'-Infinity'" },
  // `profile_table` on DuckDB is offered and refuses with `UNSUPPORTED_DIALECT` (B111).
  unservedAgentOffers: ["profile_table"],
  declaresInlineRowEdit: true,
  exportHooks: ["typedLiteral"],
  exportDdlOverrides: {},
  exportBinaryLiteral: "binaryUnhex",
  sqlWritingModules: ["src/lib/db/providers/sql/duckdb/typed-literals.ts"],
  refusedConnectionFields: null,
  credentialWarningKinds: null,
  consoleRefusal: null,
  editorLanguage: null,
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: {},
  declaredFields: [],
  readsBeneathRoots: false,
  hostPathFields: [],
  legacyBuildArguments: { count: 3, contextAt: 2 },
  withheldNameKinds: [],
} satisfies EngineCensus;
