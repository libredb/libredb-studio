import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** influxdb3's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnectedWithoutUser("influxdb3"),
  // One kind each: a measurement, whose columns are its time, tag keys and field keys, and an InfluxDB 3 table, whose
  // columns are its information-schema columns (InfluxDB spec I11, R16).
  columnKinds: ["table"],
  // No kind has a source in v1 (InfluxDB spec I11): a measurement and an InfluxDB 3 table are listed and described,
  // and neither provider implements readObjectSource.
  sourceDeclarations: [],
  implementsReadObjectSource: false,
  declaredKindCount: 1,
  keyBrowserKind: null,
  // No container level (R16): its tables are top-level objects of the session database, the Qdrant shape.
  containerPathShapes: "absent",
  // Neither offers maintenance (InfluxDB spec I1): both declare `supportsMaintenance: false`.
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  // DataFusion SQL with no container level (R16) and `double-always` quoting (R41): every segment double-quoted, no
  // terminator. Unwindowed (R9): past the file limit on Core it meets the file-limit sentence, which names the fix.
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM "Order""Items"',
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // A table's tags and fields come from the line protocol written to it, and the 3.x SQL takes no DDL.
  modifiedColumn: { reason: "InfluxDB 3's SQL takes no DDL" },
  transactionWrapper: false, // SQL, but the 3.x planner takes no DDL, so there is no table DDL to wrap (the module's `tableDdl: "refused"`)
  // Five facts probed on InfluxDB 3.12.0 Core through `POST /api/v3/query_sql`, the route the provider
  // sends on; see the influxdb3 block of tests/unit/sql/grammar.test.ts and the SQL grammar section of
  // docs/providers/influxdb3.md for the statement behind each one.
  grammarCoverage: "established",
  // SQL under the DataFusion grammar row: the provider extends SQLBaseProvider, so the SQL gate reads its text.
  sqlTextCoverage: true,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: v1 is read-only (InfluxDB spec I1), which docs/providers/influxdb3.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: null,
  budgetSentenceFiles: ["src/lib/db/providers/timeseries/influxdb/sql-agent-read.ts"],
  createTable: null,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: {
    profileComposition: "unsupported",
    // DataFusion's plain EXPLAIN; the provider declares no EXPLAIN format, so no editor strategy builds it.
    planEstimate: { kind: "prefix", prefix: "EXPLAIN" },
    planEstimateIsEditorStrategy: false,
    relationReadIsColumnRead: false,
    catalogReadMembers: [],
    declaredSchemaOfMain: null,
    statistics: "unsupported",
    catalogCapture: "unsupported",
  },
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
  unservedAgentOffers: ["profile_table"],
  declaresInlineRowEdit: false,
  exportHooks: [],
  exportDdlOverrides: {},
  exportBinaryLiteral: "binaryStandardHex",
  sqlWritingModules: [],
  refusedConnectionFields: {
    user: "InfluxDB 3 has no user name: clear User and put the token in Token.",
  },
  credentialWarningKinds: ["no-secret"],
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
  withheldNameKinds: [],
} satisfies EngineCensus;
