import {
  snowflakeAccountRefusal,
  snowflakeHostHint,
  snowflakeHostIdentity,
} from "@/lib/db/providers/sql/snowflake/account-host";
import { SNOWFLAKE_PASTE_READER, SNOWFLAKE_SEED_CHECK } from "@/lib/db/providers/sql/snowflake/connection-string";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** snowflake's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // Sign-in is a programmatic access token, so the shared password is the token: a key-pair row without a key is
  // refused by core before the build. The constructor validates nothing and opens nothing; the account, the token and
  // the role are read at connect, which no census reaches.
  connection: { ...unconnected("snowflake"), authMethod: "pat" },
  // Ten kinds, columns on tables and views only, the two describe reads.
  columnKinds: ["table", "view"],
  // Every kind but a stage has a definition, in SQL: a view's text, and GET_DDL for the rest.
  sourceDeclarations: [
    "table/sql",
    "view/sql",
    "stream/sql",
    "task/sql",
    "sequence/sql",
    "file-format/sql",
    "pipe/sql",
    "function/sql",
    "procedure/sql",
  ],
  implementsReadObjectSource: true,
  declaredKindCount: 10,
  keyBrowserKind: null,
  // Two levels, the database and the schema, each path exactly as deep.
  containerPathShapes: "exact",
  // No operation: a kill would reach other users' statements from a shared connection.
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // Off by decision, not by its prepareQuery: see DECLINED in tests/unit/db/result-pagination-capability.test.ts.
  resultPagination: false,
  // No test data: it would write on the warehouse, outside v1.
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal:
    "a user and a password, but the key-pair sign-in ignores the password and every statement runs as the connection's role, so the pair narrows no privilege",
  sendsStatementsToModel: true,
  // `double-always` quoting over the database and the schema, and no declared terminator, so `;` ends it.
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM "c0"."c1"."Order""Items";',
  migrationColumnGrammar: ['ADD COLUMN "extra" integer;', 'DROP COLUMN "old";'],
  // Snowflake parses FOREIGN KEY in ALTER TABLE and records it, unenforced on a standard table.
  foreignKeyGrammar: "key-follows-in-an-alter",
  // Its own arm: ALTER COLUMN ... SET DATA TYPE, the nullability, and a default only dropped (the snowflake block).
  modifiedColumn: "has-own-branch",
  transactionWrapper: false, // DDL commits implicitly, and each statement runs in its own session
  // The Snowflake grammar row lands with the gate and the explain format, which flip this to established.
  grammarCoverage: "established",
  // SQL, and the statement text IS what the provider submits; it extends SQLBaseProvider.
  sqlTextCoverage: true,
  // No kind declares acceptsRowWrites or acceptsSourceEdits: DDL commits implicitly and ALTER COLUMN is limited, so
  // v1 offers no object edit, which docs/providers/snowflake.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {
    declined: "a page is a full warehouse re-execution, and pages without ORDER BY can repeat or drop rows",
  },
  containerPathCaller: "src/lib/db/providers/sql/snowflake/index.ts",
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: "pair-dollar-plain-quote",
  keyScan: false,
  keyScanLevels: false,
  // Snowflake speaks HTTPS to the account host with the certificate checked against that name, so an
  // SSL mode is read by nothing.
  sslPanelWithheld: true,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: {
    hostCheck: snowflakeAccountRefusal,
    hostHint: snowflakeHostHint,
    hostIdentity: snowflakeHostIdentity,
    pasteReader: SNOWFLAKE_PASTE_READER,
    seedCheck: SNOWFLAKE_SEED_CHECK,
  },
  connectionStringToggle: false,
  agentBoundaryFiles: [],
  driverErrorRow: null,
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal:
    "Snowflake does not run through an SSH tunnel: the driver reaches the account's Snowflake hosts over HTTPS, and a tunnel forwards one address. Turn the tunnel off.",
  exportNonFinite: { NaN: "'NaN'::FLOAT", Infinity: "'inf'::FLOAT", "-Infinity": "'-inf'::FLOAT" },
  unservedAgentOffers: [],
  declaresInlineRowEdit: false,
  exportHooks: ["declareFromSample", "typedLiteral"],
  exportDdlOverrides: { numeric: "FLOAT", binary: "BINARY" },
  exportBinaryLiteral: "binaryStandardHex",
  sqlWritingModules: [
    "src/lib/db/providers/sql/snowflake/sql-writing.ts",
    "src/lib/db/providers/sql/snowflake/typed-literals.ts",
  ],
  refusedConnectionFields: null,
  credentialWarningKinds: null,
  consoleRefusal: null,
  editorLanguage: null,
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  // Snowflake's Account must be an account identifier and its role a word.
  fieldRuleBaseOverrides: { host: "myorg-myaccount", role: "analyst" },
  groundingWalkScope: "parent",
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
