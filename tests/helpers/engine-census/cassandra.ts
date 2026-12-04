import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** cassandra's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("cassandra"),
  columnKinds: ["table", "materialized_view", "type"],
  sourceDeclarations: ["table/sql", "materialized_view/sql", "index/sql", "type/sql", "function/sql", "aggregate/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 7,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM c0."Order""Items";',
  migrationColumnGrammar: ['ADD "extra" integer;', 'DROP "old";'],
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Measured on Cassandra 5.0.9, and the reason is the engine's own sentence:
  // `ALTER TABLE probe.customers ALTER name TYPE blob` answers "Altering column types
  // is no longer supported". The PostgreSQL branch's text would not even parse
  // (`ALTER COLUMN` is not in CQL's grammar), so nothing portable can be emitted.
  modifiedColumn: { reason: "no longer supports altering a column's type" },
  transactionWrapper: false, // CQL has no BEGIN/COMMIT, measured on 5.0.9 (module docstring)
  // All four facts probed 2026-08-20 against Apache Cassandra 5.0.9 over the native
  // protocol, before any provider code existed. See the SQL grammar section of
  // docs/providers/cassandra.md for the statement behind each one - and for the fifth fact this
  // record cannot hold: CQL has a THIRD comment form, `//`, and a line comment there
  // must be closed by a newline (at end of input it is a syntax error), which the
  // provider's own `prepareQuery` handles because no field here can express it.
  grammarCoverage: "established",
  // CQL is SQL-SHAPED and the answer here is about SHAPE, not about vocabulary. What
  // the editor holds is a statement built of SELECT/INSERT/UPDATE/DELETE keywords,
  // `'…'` literals with doubled quotes, `"…"` quoted names and `--` / `/* */`
  // comments - so the confirmation gate's span reader reads it correctly, and it is
  // exactly that reading which finds a write hidden behind a comment. The keywords
  // CQL LACKS (JOIN, OFFSET, EXPLAIN, subqueries - each measured as a syntax error on
  // 5.0.9) are a smaller vocabulary, not a different notation; answering false here
  // would switch the SQL checks off for text that is SQL, which is the mirror of the
  // defect #297 fixed.
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: false,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/cassandra/objects.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/cassandra/index.ts"],
  createTable: null,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: {
    profileComposition: "unsupported",
    // CQL has no EXPLAIN.
    planEstimate: "unsupported",
    planEstimateIsEditorStrategy: false,
    relationReadIsColumnRead: false,
    catalogReadMembers: [],
    declaredSchemaOfMain: null,
    statistics: "unsupported",
    catalogCapture: "unsupported",
  },
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "some",
  namedFunctions: {},
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/sql/cassandra/agent-boundary.ts"],
  driverErrorRow: null,
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal:
    "Apache Cassandra does not run through an SSH tunnel: the tunnel forwards one address, and the driver reaches every other node of the ring at the address that node advertises. Connect to the cluster directly, or turn the tunnel off.",
  exportNonFinite: null,
  // The catalog-only workflows open on Cassandra and offer both; CQL has no EXPLAIN.
  unservedAgentOffers: ["inspect_plan", "profile_table"],
  declaresInlineRowEdit: false,
  exportHooks: ["createTableKey", "rewriteDeclared", "typedLiteral"],
  exportDdlOverrides: { numeric: "DOUBLE" },
  exportBinaryLiteral: "binaryZeroX",
  sqlWritingModules: [
    "src/lib/db/providers/sql/cassandra/sql-writing.ts",
    "src/lib/db/providers/sql/cassandra/typed-literals.ts",
  ],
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
  wireCompatibleComposeServices: { ScyllaDB: "scylla" },
  declaredFields: [],
  readsBeneathRoots: false,
  hostPathFields: [],
  legacyBuildArguments: { count: 3, contextAt: 2 },
  withheldNameKinds: [],
} satisfies EngineCensus;
