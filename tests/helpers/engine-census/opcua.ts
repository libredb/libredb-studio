import { OPCUA_SEED_CHECK } from "@/lib/db/providers/industrial/opcua/connection-string";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** opcua's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("opcua"),
  // A node has attributes defined by its type in the server's model, not columns (#1677).
  columnKinds: [],
  // The one kind: a node's value and attributes open in its Source tab, rendered as JSON (#1677).
  sourceDeclarations: ["node/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 1,
  keyBrowserKind: "node",
  // One connection is one server endpoint: there is no container level to shape (#1677).
  containerPathShapes: "absent",
  // Maintenance would be a write, and this provider has no code that can write to a server (#1677).
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // A value read answers one row per node the request named, and a history read carries its own cap,
  // so neither has a second page a panel could ask for (#1677).
  resultPagination: false,
  // Generating test data would be a write, and this provider has no code that can write (#1677).
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
  // No count statement: a server publishes no count of its nodes, and a node is not a table (#1677).
  tableCount: null,
  // No migration dialect: a node has attributes defined by its type in the server's model (#1677).
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store either (#1677): a node has ATTRIBUTES defined by its type in the server's own
  // model, and this provider has no code that can write one.
  modifiedColumn: {
    reason:
      "An OPC UA node has attributes defined by its type in the server's own model, not columns, and this provider has no code that can write to a server, so there is no column definition to change.",
  },
  transactionWrapper: false, // one JSON read request, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // One JSON read request naming node ids, not SQL: no SQL grammar is established for it (#1677).
  grammarCoverage: "default",
  // A read request is a JSON document, not SQL text.
  sqlTextCoverage: false,
  // A node has attributes defined by its type in the server's model, and this provider writes nothing.
  editableKinds: [],
  // No cancel either: a read is bounded instead, at most 200 nodes or 500 values a request, and
  // the protocol has no service that stops one in flight (#1677).
  // No cancel: the eight read services the seam names have no Cancel among them.
  cancelsStatements: false,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: null,
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: true,
  // OPC UA declares `levels` with no `rootKind`: the walk's first segment is `Objects`, and no row of
  // another kind stands for it (#1677).
  keyScanLevels: true,
  // OPC UA's transport security is its own: a security mode of None, Sign or SignAndEncrypt and a pinned server
  // certificate, with the client's key pair in the installation's PKI directory. The shared panel's vocabulary
  // names nothing a server offers, and a reader who chose `require` there was refused with a word this engine
  // does not know (#1677).
  sslPanelWithheld: true,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: { seedCheck: OPCUA_SEED_CHECK },
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/industrial/opcua/agent-read.ts"],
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
  editorLanguage: null,
  maskingExemptReach: null,
  // The sentence the seed-only refusal renders for each field, written out whole.
  seedOnlyRefusals: {
    securityMode:
      "securityMode is OPC UA only: no other engine's provider reads it, so this connection would be listed as carrying it and would not. Remove securityMode from this connection.",
    serverCertificateThumbprint:
      "serverCertificateThumbprint is OPC UA only: no other engine's provider reads it, so this connection would be listed as carrying it and would not. Remove serverCertificateThumbprint from this connection.",
    securityPolicyUri:
      "securityPolicyUri is OPC UA only: no other engine's provider reads it, so this connection would be listed as carrying it and would not. Remove securityPolicyUri from this connection.",
    clientCertificatePath:
      "clientCertificatePath is OPC UA only: no other engine's provider reads it, so this connection would be listed as carrying it and would not. Remove clientCertificatePath from this connection.",
    clientPrivateKeyPath:
      "clientPrivateKeyPath is OPC UA only: no other engine's provider reads it, so this connection would be listed as carrying it and would not. Remove clientPrivateKeyPath from this connection.",
  },
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: {},
  // OPC UA's security mode and server certificate pin are drawn by the dialog; its security policy URI and client
  // certificate and private key paths are declared with no dialog, set only by the operator's seed file.
  declaredFields: [
    { field: "securityMode", class: "identity", control: "select" },
    { field: "serverCertificateThumbprint", class: "identity", control: "text" },
    { field: "securityPolicyUri", class: "identity", control: null },
    { field: "clientCertificatePath", class: "identity", control: null },
    { field: "clientPrivateKeyPath", class: "identity", control: null },
  ],
  // Agent and MCP reads are bounded by the seed's read roots.
  readsBeneathRoots: true,
  // The client certificate and private key name files on Studio's own host, which the provider reads.
  hostPathFields: ["clientCertificatePath", "clientPrivateKeyPath"],
  // OPC UA's build passes its library loader and its PKI root, the host's state directory, after the build context.
  legacyBuildArguments: { count: 5, contextAt: 2 },
} satisfies EngineCensus;
