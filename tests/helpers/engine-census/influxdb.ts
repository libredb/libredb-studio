import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** influxdb's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED (InfluxDB spec 3.3), and no user on influxdb3, which core refuses: both constructors
  // validate nothing and open nothing; the connection's rules run in connect(), which no census reaches.
  connection: unconnected("influxdb"),
  // One kind each: a measurement, whose columns are its time, tag keys and field keys, and an InfluxDB 3 table, whose
  // columns are its information-schema columns (InfluxDB spec I11, R16).
  columnKinds: ["measurement"],
  // No kind has a source in v1 (InfluxDB spec I11): a measurement and an InfluxDB 3 table are listed and described,
  // and neither provider implements readObjectSource.
  sourceDeclarations: [],
  implementsReadObjectSource: false,
  declaredKindCount: 1,
  keyBrowserKind: null,
  // Its one level is the database (InfluxDB spec I11), checked in influxql-provider.ts.
  containerPathShapes: "exact",
  // Neither offers maintenance (InfluxDB spec I1): both declare `supportsMaintenance: false`.
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
  // InfluxQL (InfluxDB spec I12): `offersCountQuery` answers false for the language, so no Count appears.
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store either: a measurement's tags and fields come from the points written to it.
  modifiedColumn: { reason: "created by the points written to it" },
  transactionWrapper: false, // an InfluxQL statement, not SQL text at all (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // InfluxQL, not SQL: the provider's own lexer reads it, so no SQL grammar is established for it, and none is read.
  grammarCoverage: "default",
  // An InfluxQL statement is not SQL text: its strings escape with a backslash, `/.../` is a regex where the parser
  // asks for one, and a `--` comment ends at a lone `\r`, none of which a SQL span reader follows (SPEC 5.7).
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: v1 is read-only (InfluxDB spec I1), which docs/providers/influxdb.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/timeseries/influxdb/influxql-provider.ts",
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
  sshTunnelRefusal: null,
  exportNonFinite: null,
  unservedAgentOffers: [],
  declaresInlineRowEdit: false,
  exportHooks: [],
  exportDdlOverrides: {},
  exportBinaryLiteral: "binaryStandardHex",
  sqlWritingModules: [],
  refusedConnectionFields: null,
  credentialWarningKinds: ["no-secret"],
  consoleRefusal: "refusal and bound",
  editorLanguage: { id: "influxql", accent: "border-hue-green/40", formats: false, console: false },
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
