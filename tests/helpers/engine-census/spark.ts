import { SPARK_PASTE_READER } from "@/lib/db/providers/sql/spark/connection-string";
import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** spark's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // UNCONNECTED without a user, which core refuses: the constructor validates nothing and opens nothing; the host, the
  // token, the catalog and the namespace are read at connect, which no census reaches.
  connection: unconnectedWithoutUser("spark"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["table/sql", "view/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 3,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal:
    "a password field and no user field: the Spark provider refuses any user, so a pair cannot open",
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM `c0`.`c1`.`Order"Items`;',
  migrationColumnGrammar: ["ADD COLUMN `extra` integer;", "DROP COLUMN `old`;"],
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: { reason: "the catalog and the table format" },
  transactionWrapper: false, // no transaction spans two statements (supportsTransactions: false)
  grammarCoverage: "established",
  sqlTextCoverage: true,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: object edit is not in this version, which
  // docs/providers/spark.md names under "Object edit".
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {
    declined:
      "a page would re-run the whole statement on the cluster, and pages without ORDER BY can repeat or drop rows",
  },
  containerPathCaller: "src/lib/db/providers/sql/spark/index.ts",
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: "raw-strings",
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: { pasteReader: SPARK_PASTE_READER },
  connectionStringToggle: false,
  agentBoundaryFiles: [],
  driverErrorRow: null,
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: true,
  declaredUnreadFields: [],
  sshTunnelRefusal: null,
  exportNonFinite: {
    NaN: "CAST('NaN' AS DOUBLE)",
    Infinity: "CAST('Infinity' AS DOUBLE)",
    "-Infinity": "CAST('-Infinity' AS DOUBLE)",
  },
  unservedAgentOffers: [],
  declaresInlineRowEdit: false,
  exportHooks: ["typedLiteral"],
  exportDdlOverrides: { text: "STRING", numeric: "DOUBLE", binary: "BINARY" },
  exportBinaryLiteral: "binaryStandardHex",
  sqlWritingModules: ["src/lib/db/providers/sql/spark/typed-literals.ts"],
  refusedConnectionFields: {
    user: "Apache Spark connections take no user: every Studio request uses one fixed Spark Connect user id, and Token is the credential. Clear User. Nothing was sent.",
  },
  credentialWarningKinds: null,
  consoleRefusal: null,
  editorLanguage: null,
  maskingExemptReach: null,
  seedOnlyRefusals: null,
  fieldRuleBaseOverrides: {},
  groundingWalkScope: "parent",
  maintenanceExtension: null,
  commitKeyword: "COMMIT",
  grammarFunctionModule: null,
  wireCompatibleComposeServices: {},
  declaredFields: [],
  readsBeneathRoots: false,
  hostPathFields: [],
  // Spark's build passes the connection and the options alone: its third parameter, the wire transport, is a test's seam.
  legacyBuildArguments: { count: 2, contextAt: null },
  withheldNameKinds: [],
} satisfies EngineCensus;
