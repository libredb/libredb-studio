import { MSSQL_PASTE_READER, MSSQL_URL_TLS } from "@/lib/db/providers/sql/mssql-connection-string";
import { MSSQL_CREATE_TABLE } from "@/lib/db/providers/sql/mssql-create-table";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** mssql's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("mssql"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["view/sql", "procedure/sql", "function/sql", "trigger/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 7,
  keyBrowserKind: null,
  containerPathShapes: "prefixes",
  maintenanceSurface: { tabs: "analyze,optimize", tree: "analyze+vacuum(optimize)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  // COUNT answers an int on SQL Server and overflows past 2,147,483,647 rows.
  tableCount: 'SELECT COUNT_BIG(*) AS row_count\nFROM c0.c1.[Order"Items];',
  migrationColumnGrammar: ["ADD [extra] integer;", "DROP COLUMN [old];"],
  foreignKeyGrammar: "key-follows-in-an-alter",
  modifiedColumn: "has-own-branch",
  transactionWrapper: "BEGIN TRANSACTION;",
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/mssql.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/mssql.ts"],
  createTable: MSSQL_CREATE_TABLE,
  scriptReadingClass: "go-batches",
  keyScan: false,
  objectModelVariants: { "server level": "refused", "agent profile": "same" },
  agentDialect: {
    profileComposition: "supplied, with an uncountable type",
    // Its plan is a session mode, and its provider declares no EXPLAIN at all.
    planEstimate: { kind: "session-mode", mode: "estimate-plan" },
    planEstimateIsEditorStrategy: false,
    relationReadIsColumnRead: false,
    catalogReadMembers: [],
    declaredSchemaOfMain: null,
    statistics: { probe: null, notesLimit: false },
    catalogCapture: "unsupported",
  },
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "some",
  namedFunctions: { urlTls: MSSQL_URL_TLS, pasteReader: MSSQL_PASTE_READER },
  connectionStringToggle: false,
  agentBoundaryFiles: [],
  driverErrorRow: { driver: "mssql", rank: 2 },
  opensLocalFile: false,
  // It declares supportsConnectionString true for the form's paste, which splits the URI into fields, but builds
  // from the fields only, so the record refuses the string.
  connectionStringFlagDisagrees: true,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal: null,
  exportNonFinite: null,
  unservedAgentOffers: [],
  declaresInlineRowEdit: true,
} satisfies EngineCensus;
