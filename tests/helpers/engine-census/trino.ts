import { TRINO_CREATE_TABLE } from "@/lib/db/providers/sql/trino/create-table";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** trino's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("trino"),
  columnKinds: ["table", "view", "materialized_view"],
  sourceDeclarations: ["table/sql", "view/sql", "materialized_view/sql", "function/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "prefixes",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM c0.c1."Order""Items"',
  migrationColumnGrammar: ['ADD COLUMN "extra" integer;', 'DROP COLUMN "old";'],
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Measured on Trino 476 and NOT an "unsupported" guess: the PostgreSQL branch's own
  // text is a SYNTAX error here (`ALTER TABLE ... ALTER COLUMN id TYPE varchar` ->
  // "line 1:50: mismatched input 'TYPE'. Expecting: '.', 'DROP', 'SET'"), and Trino's
  // own spelling then hands the question to the catalog, which answered "This
  // connector does not support setting column types". So there is no one statement a
  // portable migration could carry.
  modifiedColumn: { reason: "the connector" },
  transactionWrapper: false, // connector-dependent at best; no portable BEGIN/COMMIT (`trino/migration-ddl.ts` `NO_COLUMN_MODIFICATION`)
  // Established the same way, and for the same reason: the coordinator IS the source.
  // Probed 2026-08-20 against Trino 476 - see the SQL grammar section of
  // docs/providers/trino.md for the statement behind each of the four facts.
  grammarCoverage: "established",
  // SQL, and nothing but: the editor text is what goes to `POST /v1/statement`, and
  // the provider extends SQLBaseProvider.
  sqlTextCoverage: true,
  editableKinds: ["function"],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/trino/objects.ts",
  budgetSentenceFiles: [],
  createTable: TRINO_CREATE_TABLE,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: {
    profileComposition: "unsupported",
    // The agent path sends only a SELECT, never an EXPLAIN.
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
  // Field-based: its canonical form is a JDBC URL.
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/sql/trino/agent-boundary.ts"],
  driverErrorRow: null,
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal: null,
  exportNonFinite: null,
  // The catalog-only workflows open on Trino and offer both; the agent path sends only a SELECT, never an EXPLAIN.
  unservedAgentOffers: ["inspect_plan", "profile_table"],
  declaresInlineRowEdit: false,
  exportHooks: ["typedLiteral"],
  exportDdlOverrides: { text: "VARCHAR", binary: "VARBINARY" },
  exportBinaryLiteral: "binaryStandardHex",
  sqlWritingModules: ["src/lib/db/providers/sql/trino/typed-literals.ts"],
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
  withheldNameKinds: [],
} satisfies EngineCensus;
