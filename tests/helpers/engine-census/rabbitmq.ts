import { rabbitmqConnection } from "../rabbitmq-connection";
import type { EngineCensus } from "./index";

/** rabbitmq's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // The shared test connection: the constructor validates nothing and opens nothing.
  connection: rabbitmqConnection(),
  // One kind with columns: a stream, whose columns are the fixed shape of a read result.
  columnKinds: ["stream"],
  // Three kinds, each a document of labelled JSON parts.
  sourceDeclarations: ["stream/json", "queue/json", "exchange/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 3,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store (#1656): a stream holds messages, and the columns a read shows are the fixed shape of a message.
  modifiedColumn: {
    reason: "A stream holds messages, not rows with declared columns, so there is no column definition to change.",
  },
  transactionWrapper: false, // one JSON read request, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  grammarCoverage: "default",
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: the provider sends the broker GET requests and stream
  // reads only, never a publish or a take (#1656).
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/stream/rabbitmq/objects.ts",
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
  sshTunnelRefusal:
    "RabbitMQ connections cannot use an SSH tunnel: one tunnel carries one port, and the management API and AMQP use two.",
  exportNonFinite: null,
  unservedAgentOffers: [],
  declaresInlineRowEdit: false,
  exportHooks: [],
  exportDdlOverrides: {},
  exportBinaryLiteral: "binaryStandardHex",
  sqlWritingModules: [],
  refusedConnectionFields: {
    database:
      "RabbitMQ connections take no Database: Studio discovers the virtual hosts from the management API. Clear the field; nothing was sent.",
    namespaces:
      "RabbitMQ connections take no Namespaces: Studio discovers the virtual hosts from the management API. Clear the field; nothing was sent.",
    tlsServerName:
      "RabbitMQ connections take no TLS server name: the certificate is always checked against Host. Clear the field; nothing was sent.",
  },
  credentialWarningKinds: ["pair"],
  consoleRefusal: null,
  editorLanguage: null,
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  // The management port is 1, the census's unconnected port, so nothing real is ever reached.
  fieldRuleBaseOverrides: { port: 1 },
  groundingWalkScope: "one level",
  maintenanceExtension: null,
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: {},
} satisfies EngineCensus;
