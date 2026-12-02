import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** qdrant's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // UNCONNECTED without a user, which core refuses (vector-family spec 6.2): the constructor validates nothing and
  // opens nothing.
  connection: unconnectedWithoutUser("qdrant"),
  // One kind, a collection, whose columns are its id, its vectors and its payload fields (vector-family spec 6.3).
  columnKinds: ["collection"],
  // A collection's two-part Source, JSON under the declared language (vector-family spec 6.3).
  sourceDeclarations: ["collection/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 1,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
  // A Qdrant console request (vector-family spec 6.7): the dialect's record withholds the action; a count is the documented count request.
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store either (vector-family spec 6.3): a collection holds points whose payloads are schemaless, and
  // the columns the object browser shows are its vectors, its payload indexes and a sample of its payload keys.
  modifiedColumn: { reason: "payloads are schemaless" },
  transactionWrapper: false, // a Qdrant console request, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // A Qdrant console request, not SQL (vector-family spec 6.4): no SQL grammar is established for it, and none is read.
  grammarCoverage: "default",
  // A Qdrant console request is a request line and one JSON body, not SQL text: its strings escape with a
  // backslash and `//` opens a comment, which a SQL span reader cannot follow (vector-family spec 6.4).
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: v1 runs reads only (vector-family spec 4.4), which docs/providers/qdrant.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: null,
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: false,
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
  refusedConnectionFields: {
    user: "Qdrant has no user name: clear the connection's user, and put the API key or JWT in the password. Nothing was sent.",
  },
  credentialWarningKinds: ["jwt", "no-secret"],
  consoleRefusal: "refusal and bound",
  editorLanguage: { id: "qdrant", accent: "border-hue-pink/40", formats: true, console: true },
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
} satisfies EngineCensus;
