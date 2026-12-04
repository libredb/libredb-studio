import { DB2_PASTE_READER, DB2_URL_TLS } from "@/lib/db/providers/sql/db2/connection-string";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** db2's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // Without the shared MongoDB string: the Db2 provider reads a stored connection string at
  // construction and refuses one that is not db2:// (#786), which is the behaviour a census must
  // not have to route around.
  connection: { ...unconnected("db2"), connectionString: undefined },
  columnKinds: ["table", "view", "materialized_query_table"],
  // A module holds routines and has no text of its own to read; an alias and a sequence are rows
  // in the catalog rather than a stored definition (#786).
  sourceDeclarations: ["view/sql", "materialized_query_table/sql", "procedure/sql", "function/sql", "trigger/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 9,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,optimize", tree: "analyze+vacuum(optimize)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  // COUNT answers an INTEGER on Db2 too and overflows past 2,147,483,647 rows; v1 keeps COUNT(*),
  // see docs/providers/db2.md. The declared `double` quoting leaves a lower-case name bare (#786).
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM c0."Order""Items";',
  // Both measured on Db2 LUW 12.1.0.0 against an empty table (#786): `ALTER TABLE APP.EMPTY_T ADD
  // COLUMN "extra" integer` and `... DROP COLUMN "extra"` run. The drop leaves the table
  // REORG-pending, which a REORG clears; the statement itself is the standard one.
  migrationColumnGrammar: ['ADD COLUMN "extra" integer;', 'DROP COLUMN "old";'],
  // Measured on Db2 LUW 12.1.0.0 (#786): the trailing `ALTER TABLE … ADD CONSTRAINT … FOREIGN
  // KEY … REFERENCES …` this arm emits runs.
  foreignKeyGrammar: "key-follows-in-an-alter",
  // Db2 spells a retype `ALTER COLUMN … SET DATA TYPE`, which the PostgreSQL branch does not emit,
  // and the change can leave the table REORG-pending, so the migration names it rather than
  // carrying it (#786).
  modifiedColumn: { reason: "may leave the table REORG-pending; write the change by hand." },
  transactionWrapper: false, // no standalone `BEGIN;`: BEGIN opens a compound SQL block, the Oracle reason (#786)
  // Probed 2026-10-03 on Db2 LUW 12.1.0.0 through db2-node 1.0.22 (#786); see the db2 block of
  // tests/unit/sql/grammar.test.ts and the SQL grammar section of docs/providers/db2.md for the statement behind
  // each fact.
  grammarCoverage: "established",
  // SQL, and the statement text IS what the editor sends to the driver (#786).
  sqlTextCoverage: true,
  // No kind declares `acceptsSourceEdits`: replacing a view leaves its dependent views invalid until
  // their next use, so an edit would break objects the editor never showed (#786), which
  // docs/providers/db2.md names under "Object edit".
  editableKinds: [],
  cancelsStatements: false,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/db2/objects.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/db2/agent-read.ts"],
  createTable: null,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "refused", "agent profile": "same" },
  agentDialect: {
    profileComposition: "unsupported",
    // Its EXPLAIN writes into the explain tables, which the agent user may not write.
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
  namedFunctions: { urlTls: DB2_URL_TLS, pasteReader: DB2_PASTE_READER },
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/sql/db2/agent-read.ts"],
  driverErrorRow: { driver: "db2", rank: 4 },
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal: null,
  exportNonFinite: null,
  // The catalog-only workflows open on Db2 and offer both; its EXPLAIN writes into the explain tables, which the agent
  // user may not write.
  unservedAgentOffers: ["inspect_plan", "profile_table"],
  declaresInlineRowEdit: false,
  exportHooks: [],
  exportDdlOverrides: { text: "CLOB" },
  exportBinaryLiteral: "binaryBinaryHex",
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
  withheldNameKinds: [],
} satisfies EngineCensus;
