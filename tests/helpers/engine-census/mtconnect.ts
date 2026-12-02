import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** mtconnect's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("mtconnect"),
  // All three kinds: a data item and a condition each answer value, timestamp and sequence, and an
  // asset answers the fixed shape of an asset read (#1722).
  columnKinds: ["dataitem", "condition", "asset"],
  // The one kind: an asset IS a document, and the document is the XML the agent answered, so the
  // Source tab renders it in `xml` rather than re-encoding it as JSON. A data item and a condition
  // carry no document, so neither declares a source (#1722).
  sourceDeclarations: ["asset/xml"],
  implementsReadObjectSource: true,
  declaredKindCount: 3,
  keyBrowserKind: null,
  // One level, the agent's devices, and a path is the device name exactly as the probe document
  // spells it: nothing is prefixed and nothing is derived (#1722).
  containerPathShapes: "exact",
  // The same: every route this provider sends is a GET (#1722).
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // A read is bounded by bytes and by `count`, and the next page of a stream is the reader's own
  // next request from the sequence the last answer ended at, not a page a panel can ask for (#1722).
  resultPagination: false,
  // The same, and more plainly: every route this provider sends is a GET (#1722).
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: "no password field: the agent reads an unauthenticated HTTP endpoint",
  sendsStatementsToModel: false,
  // No count statement either: an agent publishes no count, and a data item is not a table. The
  // tree's own counts come from the probe document, which the provider already holds (#1722).
  tableCount: null,
  // No migration dialect: a data item's shape is the agent's own model, which no client writes (#1722).
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: {
    reason:
      "An MTConnect data item's shape is declared in the agent's own device model, not in columns a client can change, and every request this provider sends is a GET, so there is no column definition to change.",
  },
  // No wrapper: every request this provider sends is a GET, so there is no statement to wrap (#1722).
  transactionWrapper: false, // one JSON read request, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // One request line in a URL grammar, not SQL: no SQL grammar is established for it (#1722).
  grammarCoverage: "default",
  // A request line is a URL, not SQL text.
  sqlTextCoverage: false,
  // No kind accepts a write of any sort, and the absence is structural rather than a version's scope:
  // every route this provider sends is a GET, which docs/providers/mtconnect.md names (#1722).
  editableKinds: [],
  // No cancel either, and for OPC UA's reason: a read is bounded by bytes
  // instead, at most 16 MiB a request and one request at a time per agent, and MTConnect's
  // interface has no request that stops one in flight (#1722).
  cancelsStatements: false,
  egressGuarded: true,
  resultPaginationCase: {},
  // One level, the agent's devices, and the check runs in `deviceOf` (#1722).
  containerPathCaller: "src/lib/db/providers/industrial/mtconnect/index.ts",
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
  agentBoundaryFiles: ["src/lib/db/providers/industrial/mtconnect/agent-read.ts"],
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
  credentialWarningKinds: null,
  consoleRefusal: null,
  editorLanguage: { id: "mtconnect", accent: "border-hue-slate-alt/40", formats: false, console: true },
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
} satisfies EngineCensus;
