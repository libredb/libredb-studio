import { DATABEND_PASTE_READER } from "@/lib/db/providers/sql/databend/connection-string";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** databend's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED (design 2.3): the constructor never dials or throws, and the connection's rules,
  // Warehouse's among them, run in connect(), which no census reaches.
  connection: unconnected("databend"),
  // Four kinds, each with columns (design 2.4): a table, a view, a materialized view and a dynamic table.
  columnKinds: ["table", "view", "materialized_view", "dynamic_table"],
  // Every kind has a source (design 2.4), Databend's own SQL text.
  sourceDeclarations: ["table/sql", "view/sql", "materialized_view/sql", "dynamic_table/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  // Two levels, the catalog and the database, each path exactly as deep (design 2.4).
  containerPathShapes: "exact",
  // Its one operation is `kill`, a session's and never an object row's (design 2.4).
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // `LIMIT n OFFSET m` is native, and it inherits `SQLBaseProvider.prepareQuery` (design 2.4).
  resultPagination: true,
  // No test data (design 2.4).
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  // `backtick-always` quoting (design 5.1) over the catalog and the database, and no declared terminator, so `;` ends it.
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM `c0`.`c1`.`Order"Items`;',
  // Databend's ALTER TABLE takes the standard ADD COLUMN and DROP COLUMN, with its backtick name quote.
  migrationColumnGrammar: ["ADD COLUMN `extra` integer;", "DROP COLUMN `old`;"],
  // Constraints are CHECK only in Databend's grammar, and nothing declares or reports a foreign key (design 2.4).
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Measured (probe L8), and NOT a claim that Databend cannot modify a column: `MODIFY COLUMN` changes type,
  // nullability and comment with the data kept. The MySQL spelling this generator writes fails `NOT NULL` on an
  // empty table (1058) and drops a default it does not restate, and the PostgreSQL spelling is a parse error (1005).
  modifiedColumn: { reason: "Databend has ALTER TABLE ... MODIFY COLUMN" },
  transactionWrapper: false, // a DDL statement commits the open transaction, so BEGIN; brackets nothing, the Oracle reason (module docstring)
  // Read off Databend's own lexer (`token.rs`) and parser, and the trailing clause measured on the pinned image (L3);
  // see the databend block of tests/unit/sql/grammar.test.ts and the SQL grammar section of
  // docs/providers/databend.md for the source behind each fact.
  grammarCoverage: "established",
  // SQL, and the statement text IS what the editor sends to `POST /v1/query`; the provider extends SQLBaseProvider.
  sqlTextCoverage: true,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: object edit is not implemented in this version
  // (design 2.3), which docs/providers/databend.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/databend/index.ts",
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "some",
  namedFunctions: { pasteReader: DATABEND_PASTE_READER },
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
  exportNonFinite: { NaN: "'NaN'::FLOAT", Infinity: "'inf'::DOUBLE", "-Infinity": "'-inf'::FLOAT" },
  unservedAgentOffers: [],
  declaresInlineRowEdit: false,
  exportHooks: ["typedLiteral"],
  exportDdlOverrides: { text: "VARCHAR", numeric: "DOUBLE", binary: "BINARY" },
  exportBinaryLiteral: "binaryUnhex",
  sqlWritingModules: ["src/lib/db/providers/sql/databend/typed-literals.ts"],
  refusedConnectionFields: null,
  credentialWarningKinds: ["pair"],
  consoleRefusal: null,
  editorLanguage: null,
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: {},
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
