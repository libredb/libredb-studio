import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** oxia's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // UNCONNECTED without a user, which core refuses (SB3-1.3): the constructor validates nothing and opens nothing; the
  // fields are read at connect, which no census reaches.
  connection: unconnectedWithoutUser("oxia"),
  // No kind has columns (consistency ruling 24): a shard and a key are listed and their Source read, and neither
  // declares `hasColumns` (SB2-7.1).
  columnKinds: [],
  // Both kinds have a source, JSON under the declared language (DECISIONS O13): a shard's answer and a key's
  // record, serialised by the provider.
  sourceDeclarations: ["shard/json", "key/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: "key",
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal:
    "a password field and no user field: the Oxia provider refuses any user, so a pair cannot open",
  sendsStatementsToModel: false,
  // One `oxia client` read command (SB2-4.3): the dialect's record withholds the action, and Oxia has no count.
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store either (SB2-4.3): a key holds opaque bytes, and the columns a read shows are a record's fixed
  // shape, which nothing declares.
  modifiedColumn: { reason: "has no schema, so there is no column definition to change" },
  transactionWrapper: false, // an `oxia client` read command, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // One `oxia client` read command, not SQL (SB2-4.3): no SQL grammar is established for it, and none is read.
  grammarCoverage: "default",
  // An `oxia client` read command is words split by POSIX shell rules, not SQL text: its quoting is the shell's,
  // which a SQL span reader would report as unreadable (SB2-4.3).
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: v1 reads only, whatever `readOnly` says
  // (DECISIONS O1), which docs/providers/oxia.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: null,
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: true,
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
  refusedConnectionFields: {
    user: "Oxia has no user name: clear User. A bearer token goes under Token.",
  },
  credentialWarningKinds: ["jwt"],
  consoleRefusal: "refusal and bound",
  editorLanguage: { id: "oxia", accent: "border-hue-purple-alt/40", formats: false, console: false },
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: {},
} satisfies EngineCensus;
