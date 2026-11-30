import { ORACLE_PASTE_READER } from "@/lib/db/providers/sql/oracle-connection-string";
import { ORACLE_CREATE_TABLE } from "@/lib/db/providers/sql/oracle-create-table";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** oracle's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("oracle"),
  columnKinds: ["table", "view", "materialized_view"],
  sourceDeclarations: [
    "table/sql",
    "view/sql",
    "materialized_view/sql",
    "synonym/sql",
    "sequence/sql",
    "package/sql",
    "procedure/sql",
    "function/sql",
    "trigger/sql",
  ],
  implementsReadObjectSource: true,
  declaredKindCount: 9,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,optimize", tree: "analyze+vacuum(optimize)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM "c0"."Order""Items"',
  migrationColumnGrammar: ['ADD ("extra" integer);', 'DROP COLUMN "old";'],
  foreignKeyGrammar: "key-follows-in-an-alter",
  modifiedColumn: "has-own-branch",
  transactionWrapper: false, // DDL commits implicitly; BEGIN starts a PL/SQL block.
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/oracle/index.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/oracle/agent-read.ts"],
  createTable: ORACLE_CREATE_TABLE,
  scriptReadingClass: "pl-sql-units",
  keyScan: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: {
    profileComposition: "unsupported",
    // Its EXPLAIN PLAN writes into PLAN_TABLE, which the read-only user is refused.
    planEstimate: "unsupported",
    planEstimateIsEditorStrategy: false,
    relationReadIsColumnRead: false,
    catalogReadMembers: [],
    declaredSchemaOfMain: null,
    statistics: "unsupported",
    catalogCapture: "unsupported",
  },
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "some",
  namedFunctions: { pasteReader: ORACLE_PASTE_READER },
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/sql/oracle/agent-read.ts"],
} satisfies EngineCensus;
