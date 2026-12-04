import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** prometheus's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("prometheus"),
  // One kind has columns: a metric, whose columns are its label names, then `timestamp` and
  // `value` (#1085 4.2). Rule groups, rules, scrape pools and targets describe none.
  columnKinds: ["metric"],
  // Every kind has a source, and every source is JSON the provider serialises from the API's own
  // answer, under the `rendered` origin (#1085 4.4).
  sourceDeclarations: [
    "metric/json",
    "rule_group/json",
    "recording_rule/json",
    "alerting_rule/json",
    "scrape_pool/json",
    "target/json",
  ],
  implementsReadObjectSource: true,
  declaredKindCount: 6,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store (#1085): a metric is what scrapes and rules write, not a declared table.
  modifiedColumn: { reason: "written by scrapes and recording rules" },
  transactionWrapper: false, // not SQL text at all (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // PromQL, not SQL (#1085): no SQL grammar is established for it, and none is read.
  grammarCoverage: "default",
  // A PromQL expression is not SQL text: its strings escape with a backslash, which a SQL span
  // reader cannot follow (#1085).
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: the product offers no write
  // path to Prometheus at all (#1085 sections 2 and 4.5), which docs/providers/prometheus.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: null,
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
  agentBoundaryFiles: ["src/lib/db/providers/timeseries/prometheus/agent-read.ts"],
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
  editorLanguage: { id: "promql", accent: "border-hue-indigo/40", formats: false, console: false },
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: null,
  groundingWalkScope: null,
  maintenanceExtension: null,
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: { VictoriaMetrics: "victoriametrics" },
  declaredFields: [],
  readsBeneathRoots: false,
  hostPathFields: [],
  legacyBuildArguments: { count: 3, contextAt: 2 },
  withheldNameKinds: [],
} satisfies EngineCensus;
