import { SQLITE_CREATE_TABLE } from "@/lib/db/providers/sql/sqlite-create-table";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** sqlite's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("sqlite"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["table/sql", "view/sql", "index/sql", "trigger/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,reindex", tree: "analyze", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: "no password field: a file opened by path has no principal",
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM "Order""Items";',
  migrationColumnGrammar: ['ADD COLUMN "extra" integer;', 'Cannot drop column "old" directly.'],
  foreignKeyGrammar: {
    distinguishingClause: "A foreign key is declarable only as a CREATE TABLE constraint;",
  },
  modifiedColumn: "has-own-branch",
  transactionWrapper: false, // runs its own transaction (module docstring)
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/sqlite.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/sqlite.ts"],
  createTable: SQLITE_CREATE_TABLE,
  scriptReadingClass: "trigger-body-whole",
  keyScan: false,
  objectModelVariants: { "server level": "refused", "agent profile": "same" },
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
    catalogCapture: {
      kinds: ["columns", "indexes"],
      kindWords: { table: "table", view: "view", index: "index", trigger: "trigger" },
    },
  },
  // It embeds SQLite: no declaration names an instant or an exact decimal, and every key is float64.
  inlineEditTypeNames: "none, every key float64",
  exportStandsAlone: "every bare type name but the four the affinity narrows",
  namedFunctions: {},
  connectionStringToggle: false,
  agentBoundaryFiles: [],
} satisfies EngineCensus;
