import { LIBSQL_PASTE_READER } from "@/lib/db/providers/sql/libsql/connection-string";
import { SQLITE_CREATE_TABLE } from "@/lib/db/providers/sql/sqlite-create-table";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** libsql's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("libsql"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["table/sql", "view/sql", "index/sql", "trigger/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "reindex", tree: "", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM "Order""Items";',
  migrationColumnGrammar: ['ADD COLUMN "extra" integer;', 'DROP COLUMN "old";'],
  foreignKeyGrammar: { distinguishingClause: "SQLite declares one only in CREATE TABLE;" },
  // NOT "has-own-branch": libSQL accepts DROP COLUMN and RENAME COLUMN (measured on
  // sqld 0.24.33), so it takes the generic branch for those and only the column
  // MODIFICATION is inexpressible - which is what `libsql/migration-ddl.ts` `NO_COLUMN_MODIFICATION` records.
  modifiedColumn: {
    reason: "SQLite cannot retype a column; recreate the table and copy the rows.",
  },
  transactionWrapper: false, // SQLite fork, same reasoning, plus its own Hrana-stream note (module docstring)
  // Re-measured over Hrana rather than inherited from SQLite's: all four facts
  // answered the same way on sqld 0.24.33 (#, brackets, nesting, q'…'), which is why
  // its declaration states SQLite's grammar facts.
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: false,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/libsql/objects.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/libsql/agent-read.ts", "src/lib/db/providers/sql/libsql/index.ts"],
  // libSQL embeds SQLite: SQLite's own object, shared by import and never by a type-id branch.
  createTable: SQLITE_CREATE_TABLE,
  scriptReadingClass: "trigger-body-whole",
  keyScan: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: {
    profileComposition: "supplied",
    planEstimate: { kind: "prefix", prefix: "EXPLAIN QUERY PLAN" },
    planEstimateIsEditorStrategy: true,
    relationReadIsColumnRead: true,
    catalogReadMembers: ["declaredSchema"],
    declaredSchemaOfMain: "main",
    statistics: {
      probe: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'",
      notesLimit: true,
    },
    catalogCapture: "unsupported",
  },
  // It embeds SQLite: no declaration names an instant or an exact decimal, and every key is float64.
  // Measured 2026-09-18 and 2026-09-19 on libSQL server v0.24.33 over its HTTP pipeline, as on bun:sqlite:
  // REAL, FLOAT, DOUBLE and DOUBLE PRECISION each stored a `real`, and a DATE, DATETIME or TIMESTAMP key
  // came back as the text or integer it was written as.
  inlineEditTypeNames: "none, every key float64",
  exportStandsAlone: "every bare type name but the four the affinity narrows",
  namedFunctions: { pasteReader: LIBSQL_PASTE_READER },
  // `libsql://<database>-<org>.turso.io?authToken=<jwt>` is the URL Turso's own CLI prints, so there is a
  // real string to paste here.
  connectionStringToggle: true,
  agentBoundaryFiles: [
    "src/lib/db/providers/sql/libsql/agent-read.ts",
    "src/lib/db/providers/sql/libsql/agent-boundary.ts",
  ],
} satisfies EngineCensus;
