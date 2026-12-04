import { ETCD_SEED_CHECK } from "@/lib/db/providers/keyvalue/etcd/connection-string";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** etcd's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED (#1089 3.1): the provider validates nothing in its constructor, so its
  // declarations answer for this connection whatever it holds.
  connection: unconnected("etcd"),
  // One kind has columns: a key-prefix group, whose columns are the fixed shape of a `get` row (#1089 4.2).
  // Keys, members, leases, users and roles describe none.
  columnKinds: ["prefix"],
  // Every kind but the key-prefix group has a source, JSON under the declared language (#1089 4.4): a key's
  // value and metadata, and a member's, a lease's, a user's and a role's answer, serialised by the provider.
  sourceDeclarations: ["key/json", "member/json", "lease/json", "user/json", "role/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 6,
  keyBrowserKind: "key",
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
  // An etcdctl command line (#1089): the dialect is declared and a key-prefix group is a derived grouping,
  // either of which withholds the action (`offersCountQuery`).
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store (#1089): a key-prefix group holds keys whose values are bytes.
  modifiedColumn: { reason: "not rows with declared columns" },
  transactionWrapper: false, // an etcdctl command, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // An etcdctl command, not SQL (#1089): no SQL grammar is established for it, and none is read.
  grammarCoverage: "default",
  // An etcdctl command line is not SQL text: `commands.ts` reads its words by the shell's rules and a txn
  // body by etcdctl's, neither of which a SQL span reader follows (#1089).
  sqlTextCoverage: false,
  // A key's value, edited through one guarded Txn (#1089 4.5), measured on etcd v3.7.2.
  editableKinds: ["key"],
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
  namedFunctions: { seedCheck: ETCD_SEED_CHECK },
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
  credentialWarningKinds: null,
  consoleRefusal: null,
  editorLanguage: { id: "etcd", accent: "border-hue-sky/40", formats: false, console: false },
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
  withheldNameKinds: [],
} satisfies EngineCensus;
