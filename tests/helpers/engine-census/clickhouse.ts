import { CLICKHOUSE_PASTE_READER } from "@/lib/db/providers/sql/clickhouse/connection-string";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** clickhouse's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("clickhouse"),
  columnKinds: ["table", "view", "materialized_view", "dictionary"],
  sourceDeclarations: ["table/sql", "view/sql", "materialized_view/sql", "dictionary/sql", "function/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 5,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,optimize", tree: "analyze+vacuum(optimize)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM c0."Order""Items";',
  migrationColumnGrammar: ['ADD COLUMN "extra" integer;', 'DROP COLUMN "old";'],
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: "has-own-branch",
  transactionWrapper: false, // ClickHouse's transaction support is experimental and setting-gated, not a safe default; today's code wraps it anyway, which this fixes
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/clickhouse/objects.ts",
  budgetSentenceFiles: [
    "src/lib/db/providers/sql/clickhouse/agent-read.ts",
    "src/lib/db/providers/sql/clickhouse/index.ts",
  ],
  createTable: null,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: {
    profileComposition: "unsupported",
    planEstimate: { kind: "prefix", prefix: "EXPLAIN json = 1, indexes = 1" },
    planEstimateIsEditorStrategy: true,
    relationReadIsColumnRead: false,
    catalogReadMembers: [],
    declaredSchemaOfMain: null,
    statistics: "unsupported",
    catalogCapture: "unsupported",
  },
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "some",
  namedFunctions: { pasteReader: CLICKHOUSE_PASTE_READER },
  // Its HTTP endpoint is itself a URL, so a user routinely has one to paste.
  connectionStringToggle: true,
  agentBoundaryFiles: [
    "src/lib/db/providers/sql/clickhouse/agent-read.ts",
    "src/lib/db/providers/sql/clickhouse/agent-boundary.ts",
  ],
} satisfies EngineCensus;
