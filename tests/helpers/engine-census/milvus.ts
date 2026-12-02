import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** milvus's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED (vector-family spec 5.7): the constructor validates nothing and opens nothing.
  connection: unconnected("milvus"),
  // One kind, a collection, whose columns are its fields (vector-family spec 5.3).
  columnKinds: ["collection"],
  // A collection's two-part Source, JSON under the declared language (vector-family spec 5.3).
  sourceDeclarations: ["collection/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 1,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "load,release" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
  // A Milvus console request (vector-family spec 5.7): the dialect's record withholds the action; a count is the documented count(*) request.
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store either (vector-family spec 5.3): a collection's schema is declared through Milvus's own collection
  // API, and the columns the object browser shows are its fields, which no SQL statement alters.
  modifiedColumn: { reason: "Milvus's own collection API" },
  transactionWrapper: false, // a Milvus console request, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // A Milvus console request, not SQL (vector-family spec 5.4): no SQL grammar is established for it, and none is read.
  grammarCoverage: "default",
  // A Milvus console request is a route line and one JSON body, not SQL text: its strings escape with a backslash,
  // which a SQL span reader cannot follow (vector-family spec 5.4).
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: v1 writes no data (vector-family spec 5.7), which docs/providers/milvus.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/vector/milvus/index.ts",
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: {},
  connectionStringToggle: false,
  agentBoundaryFiles: [],
  driverErrorRow: null,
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
  sqlWritingModules: [],
  refusedConnectionFields: null,
  credentialWarningKinds: ["pair", "no-secret"],
  consoleRefusal: "refusal and bound",
  editorLanguage: { id: "milvus", accent: "border-hue-teal/40", formats: true, console: true },
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  /**
   * Load and Release per collection (vector-family spec 5.8), each with a preview, Release behind the typed collection
   * name, and the engine user named in the audit rows.
   */
  maintenanceExtension: {
    entityOperations: [
      { type: "load", label: "Load" },
      { type: "release", label: "Release" },
    ],
    previews: 2,
    typedTargets: 1,
    previewMaintenance: "function",
    engineUser: "function",
  },
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: {},
} satisfies EngineCensus;
