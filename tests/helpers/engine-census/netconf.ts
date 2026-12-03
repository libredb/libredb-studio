import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** netconf's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("netconf"),
  // first committed, which was a claim about `describeObject` rather than about the declaration
  // this census measures; see docs/providers/netconf.md section 6.3 for what each surface answers.
  columnKinds: ["node"],
  sourceDeclarations: ["node/plaintext", "key/xml"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: "key",
  // datastore and a module), which is the same shape the other absent engines are in.
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: {
    reason:
      "A NETCONF node's shape is declared in the device's YANG module, which the device serves and a client reads, and this provider builds four read operations and a close, and nothing else, so there is no column definition here for anything to change.",
  },
  transactionWrapper: false, // one JSON read request, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  grammarCoverage: "default",
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: the provider builds four read
  // operations and a close, and no function in it can build an `<edit-config>`, a `<commit>` or a
  // `<lock>` at all (#1724), which docs/providers/netconf.md names under "Object edit (#789)".
  editableKinds: [],
  // No cancel either, and the reason is the protocol's: RFC 6241 has no operation that stops a
  // read in flight, and this provider holds one request per session, so there is nothing to
  // cancel and nothing to cancel it with. A read is bounded instead, by the session's deadline
  // and the framing's byte cap (#1724).
  cancelsStatements: false,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: null,
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: true,
  // NETCONF declares `levels`: a device is addressed by datastore and then by YANG module, so its walk
  // has two container levels where every other level-scan engine has one (#1724).
  keyScanLevels: true,
  // NETCONF is the same shape as OPC UA with one difference worth stating: RFC 6242 carries it over SSH, so the
  // host key pin in `hostKeyFingerprint` is what secures the dial, and MEASURED, no file under
  // `providers/network/netconf/` read `sslMode`, `sslCa`, `sslCert`, `sslKey` or `rejectUnauthorized`. The panel
  // was not answered with the wrong word there; it was read by nothing at all, so a reader who chose `verify-full`
  // was shown no objection and given no verification (#1722).
  sslPanelWithheld: true,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: {},
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/network/netconf/agent-read.ts"],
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
  // The sentence the seed-only refusal renders for the field, written out whole.
  seedOnlyRefusals: {
    hostKeyFingerprint:
      "hostKeyFingerprint is NETCONF only: no other engine's provider reads it, so this connection would be listed as carrying it and would not. Remove hostKeyFingerprint from this connection.",
  },
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: {},
  declaredFields: [{ field: "hostKeyFingerprint", class: "identity", control: "text" }],
  readsBeneathRoots: false,
  hostPathFields: [],
  legacyBuildArguments: { count: 3, contextAt: 2 },
} satisfies EngineCensus;
