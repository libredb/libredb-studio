import { MONGODB_PASTE_READER } from "@/lib/db/providers/document/mongodb/connection-string";
import { MONGODB_REDACTION_READER } from "@/lib/db/providers/document/mongodb/sql-grammar";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** mongodb's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("mongodb"),
  columnKinds: ["collection", "view"],
  sourceDeclarations: ["view/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,vacuum,check", tree: "analyze+vacuum(vacuum)", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  // The database rides as its own key (#843), or the count answers for the connected
  // database's same-named collection.
  tableCount: '{\n  "database": "c0",\n  "collection": "Order\\"Items",\n  "operation": "count",\n  "filter": {}\n}',
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: { reason: "schemaless" },
  transactionWrapper: false, // not SQL text at all (`readsSqlText: false`); wrapping non-SQL in SQL statements is wrong regardless of Mongo's own transaction API
  // Not SQL at all: see `sqlTextCoverage`.
  grammarCoverage: "default",
  sqlTextCoverage: false,
  editableKinds: [],
  cancelsStatements: false,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/document/mongodb/index.ts",
  budgetSentenceFiles: ["src/lib/db/providers/document/mongodb/agent-read.ts"],
  createTable: null,
  scriptReadingClass: null,
  keyScan: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: {
    pasteReader: MONGODB_PASTE_READER,
    redactionReader: MONGODB_REDACTION_READER,
  },
  // A user routinely has a full URI for it (mongodb+srv).
  connectionStringToggle: true,
  agentBoundaryFiles: [
    "src/lib/db/providers/document/mongodb/agent-read.ts",
    "src/lib/db/providers/document/mongodb/agent-boundary.ts",
  ],
  driverErrorRow: { driver: "mongodb", rank: 5 },
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal: null,
  exportNonFinite: null,
  unservedAgentOffers: [],
  declaresInlineRowEdit: false,
  exportHooks: [],
  exportDdlOverrides: {},
  exportBinaryLiteral: "binaryStandardHex",
  sqlWritingModules: ["src/lib/db/providers/document/mongodb/sql-writing.ts"],
  refusedConnectionFields: null,
  credentialWarningKinds: null,
  consoleRefusal: null,
  editorLanguage: null,
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
} satisfies EngineCensus;
