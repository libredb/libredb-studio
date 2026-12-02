import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** druid's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("druid"),
  columnKinds: ["datasource", "system_table", "lookup"],
  sourceDeclarations: [],
  implementsReadObjectSource: false,
  declaredKindCount: 3,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM "c0"."Order""Items";',
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: { reason: "no ALTER TABLE" },
  transactionWrapper: false, // "Druid SQL has no ALTER TABLE" and no transaction concept at all (the druid module's `refusal`)
  // Read off Druid's Calcite parser (`Parser.jj` at druid-37.0.0) and probed 2026-10-28 on apache/druid:37.0.0 over
  // `POST /druid/v2/sql`; see the SQL grammar section of docs/providers/druid.md and `druid-grammar.test.ts` for
  // the statement behind each fact.
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: false,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/druid/objects.ts",
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: "pair-dollar-plain-quote",
  keyScan: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: {
    profileComposition: "unsupported",
    // The agent path sends only a SELECT, never an EXPLAIN PLAN FOR.
    planEstimate: "unsupported",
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
  // Field-based on purpose: it has no URI convention for its HTTP SQL API (its JDBC driver uses
  // `jdbc:avatica:remote:url=...`), so there is no string a user could paste.
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/sql/druid/agent-boundary.ts"],
  driverErrorRow: null,
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal: null,
  exportNonFinite: null,
  // The catalog-only workflows open on Druid and offer both; the agent path sends only a SELECT, never an EXPLAIN.
  unservedAgentOffers: ["inspect_plan", "profile_table"],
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
} satisfies EngineCensus;
