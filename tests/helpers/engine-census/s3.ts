import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** s3's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED: the constructor validates nothing and opens nothing; the fields are read at connect,
  // which no census reaches.
  connection: unconnected("s3"),
  // Neither kind has columns: a bucket and an object are listed and their Source read, and neither declares
  // `hasColumns`.
  columnKinds: [],
  // Both kinds have a source, JSON under the declared language: a bucket's parts and an object's metadata
  // and preview, serialised by the provider.
  sourceDeclarations: ["bucket/json", "object/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: "object",
  // No container level at all: buckets are object rows, so no path shape is declared.
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // One AWS CLI subset command per run; the console pages with --starting-token, never with LIMIT and OFFSET.
  resultPagination: false,
  // No test data: v1 sends no write.
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
  // One AWS CLI subset read command: the dialect's record withholds the action, and a bucket has no row count.
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store: an object is bytes under a key, and the columns a listing shows are its fixed shape.
  modifiedColumn: { reason: "with no schema, so there is no column definition to change" },
  transactionWrapper: false, // one AWS CLI subset command, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  grammarCoverage: "default",
  // AWS CLI words split by POSIX shell rules, not SQL text.
  sqlTextCoverage: false,
  // No kind declares acceptsRowWrites or acceptsSourceEdits: v1 reads only, whatever readOnly says, which
  // docs/providers/s3.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: { treeClickPath: ["app/orders"] },
  containerPathCaller: null,
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: true,
  keyScanLevels: true,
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
  credentialWarningKinds: ["pair", "pair"],
  consoleRefusal: "refusal and bound",
  editorLanguage: { id: "s3", accent: "border-hue-indigo-alt/40", formats: false, console: false },
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: {},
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
