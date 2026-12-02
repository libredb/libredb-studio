import { COUCHBASE_PASTE_READER } from "@/lib/db/providers/document/couchbase/connection-string";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** couchbase's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("couchbase"),
  columnKinds: ["collection"],
  sourceDeclarations: ["function/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 3,
  keyBrowserKind: null,
  containerPathShapes: "prefixes",
  maintenanceSurface: { tabs: "analyze,reindex", tree: "analyze", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM `c0`.`c1`.`Order"Items`;',
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: { reason: "schemaless JSON documents" },
  transactionWrapper: false, // has transactions, but spells them `BEGIN TRANSACTION` + a txid every later statement must carry, not something a flat file expresses (docs/providers/couchbase.md §13)
  // Read off the SQL++ lexer (`n1ql.nex`) and probed 2026-10-28 on Couchbase Server 8.0.2 Community over
  // `POST /query/service`; see the couchbase block of tests/unit/sql/grammar.test.ts and the SQL grammar section of
  // docs/providers/couchbase.md for the statement behind each fact.
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: false,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/document/couchbase/objects.ts",
  budgetSentenceFiles: ["src/lib/db/providers/document/couchbase/index.ts"],
  createTable: null,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "refused", "agent profile": "same" },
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
  exportStandsAlone: "none",
  namedFunctions: { pasteReader: COUCHBASE_PASTE_READER },
  // A user routinely has a full URI for it (couchbase://, couchbases://).
  connectionStringToggle: true,
  agentBoundaryFiles: ["src/lib/db/providers/document/couchbase/agent-boundary.ts"],
  driverErrorRow: null,
  opensLocalFile: false,
  connectionStringFlagDisagrees: false,
  consentDeadline: null,
  fileAccessPosture: null,
  endsOpenQueryTransaction: false,
  declaredUnreadFields: [],
  sshTunnelRefusal:
    "Couchbase does not run through an SSH tunnel: the tunnel forwards one port, and queries go to the query service, on another port, at the address the cluster's node map advertises. Turn the tunnel off.",
  exportNonFinite: null,
  // The catalog-only workflows open on Couchbase and offer both; the agent path sends only a SELECT, never an EXPLAIN.
  unservedAgentOffers: ["inspect_plan", "profile_table"],
  declaresInlineRowEdit: false,
  exportHooks: [],
  exportDdlOverrides: {},
  exportBinaryLiteral: "binaryTextBackslash",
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
} satisfies EngineCensus;
