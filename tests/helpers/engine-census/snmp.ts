import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** snmp's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("snmp"),
  // Both kinds: a table's columns are the ones its entry declares in the bundled MIB modules, and a
  // scalar group's are its scalars, read from the same modules with no request to the agent.
  columnKinds: ["scalars", "table"],
  // No kind declares `hasSource`. SNMP's objects are values read from a numbered tree, and
  // there is no text behind one for a Source tab to show.
  sourceDeclarations: [],
  // SNMP (#1721): every kind it declares answers values read from a numbered tree, and there is no
  // text behind one, so it declares no source-bearing kind at all.
  implementsReadObjectSource: false,
  declaredKindCount: 2,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal:
    "a password field and no user field: the community is the whole credential, and a user is ignored",
  sendsStatementsToModel: false,
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: {
    reason:
      "An SNMP object's type is declared in the MIB module the device was built with, not in columns a client can change, and this provider's valve refuses any PDU that is not a Get, GetNext or GetBulk, so there is no column definition to change.",
  },
  transactionWrapper: false, // a Get is not SQL text and there is no table DDL to wrap
  grammarCoverage: "default",
  sqlTextCoverage: false,
  editableKinds: [],
  // No cancel either, and the reason is UDP's: a Get is one datagram out and one back, with
  // nothing in RFC 3416 that stops one in flight. A read is bounded instead, by the walk's
  // budget and by what one datagram can carry (#1721).
  cancelsStatements: false,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: null,
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: false,
  keyScanLevels: false,
  // SNMP has no session to secure at all: the transport is bare UDP (`createSocket("udp4")`), and MEASURED,
  // the nineteen files of that provider read `sslMode`, `sslCa`, `sslCert`, `sslKey` and `rejectUnauthorized`
  // zero times. Its own consent hint says there is no transport security under a v2c datagram, which a panel
  // offering `verify-full` beside it would contradict; v3's answer is USM, inside the message (#1721).
  sslPanelWithheld: true,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: {},
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/network/snmp/agent-read.ts"],
  driverErrorRow: null,
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal:
    "SNMP does not run through an SSH tunnel: the tunnel forwards TCP, and SNMP reads travel as UDP datagrams. Turn the tunnel off.",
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
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: {},
  declaredFields: [],
  readsBeneathRoots: false,
  hostPathFields: [],
  legacyBuildArguments: { count: 3, contextAt: 2 },
} satisfies EngineCensus;
