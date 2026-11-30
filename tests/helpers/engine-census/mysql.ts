import { MYSQL_PASTE_READER, MYSQL_URL_TLS } from "@/lib/db/providers/sql/mysql-connection-string";
import { MYSQL_CREATE_TABLE } from "@/lib/db/providers/sql/mysql-create-table";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** mysql's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("mysql"),
  columnKinds: ["table", "view"],
  // The MySQL branch only. MariaDB's two extra kinds are asserted separately, because an
  // unconnected provider cannot show them.
  sourceDeclarations: [
    "table/mysql",
    "view/mysql",
    "procedure/mysql",
    "function/mysql",
    "trigger/mysql",
    "event/mysql",
  ],
  implementsReadObjectSource: true,
  declaredKindCount: 6,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,optimize,check", tree: "analyze+vacuum(optimize)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM c0.`Order"Items`;',
  migrationColumnGrammar: ["ADD COLUMN `extra` integer;", "DROP COLUMN `old`;"],
  foreignKeyGrammar: "key-follows-in-an-alter",
  modifiedColumn: "has-own-branch",
  transactionWrapper: "BEGIN;",
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/mysql.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/mysql.ts"],
  createTable: MYSQL_CREATE_TABLE,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  objectModelVariants: { "server level": "refused", "agent profile": "same" },
  agentDialect: {
    profileComposition: "supplied",
    planEstimate: { kind: "prefix", prefix: "EXPLAIN FORMAT=JSON" },
    planEstimateIsEditorStrategy: true,
    relationReadIsColumnRead: false,
    catalogReadMembers: [],
    declaredSchemaOfMain: null,
    statistics: "unsupported",
    catalogCapture: "unsupported",
  },
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "some",
  namedFunctions: { urlTls: MYSQL_URL_TLS, pasteReader: MYSQL_PASTE_READER },
  connectionStringToggle: false,
  agentBoundaryFiles: [],
} satisfies EngineCensus;
