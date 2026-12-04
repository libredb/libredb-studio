import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** neo4j's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED: the constructor validates nothing and opens nothing (Neo4j spec 6.1).
  connection: unconnected("neo4j"),
  // Two kinds have columns: a node label and a relationship type, whose columns are the property keys the
  // server reports for them (Neo4j spec 4.1). Indexes and constraints describe none.
  columnKinds: ["label", "relationship_type"],
  // No kind has a source in v1 (Neo4j spec 4.1): a label, a relationship type, an index and a constraint are
  // listed and described, and the provider implements no readObjectSource.
  sourceDeclarations: [],
  implementsReadObjectSource: false,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  // Cypher (Neo4j spec 6.5): `offersCountQuery` answers false for the language, so no Count appears.
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Not a table store: a label groups nodes whose properties are not declared columns.
  modifiedColumn: { reason: "not declared columns" },
  transactionWrapper: false, // a Cypher statement, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // Cypher, not SQL: the graph lexer reads it, so no SQL grammar is established for it, and none is read.
  grammarCoverage: "default",
  // A Cypher statement is not SQL text: its strings escape with a backslash, `//` opens a comment and a
  // backtick quotes a name, none of which a SQL span reader follows (Neo4j spec 5.5).
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: the provider is read-only in its first
  // version and refuses every write before sending it (Neo4j spec 4.1, 5.5), which docs/providers/neo4j.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: null,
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
  agentBoundaryFiles: ["src/lib/db/providers/graph/neo4j/agent-boundary.ts"],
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
  credentialWarningKinds: null,
  consoleRefusal: null,
  editorLanguage: { id: "graph-cypher", accent: "border-hue-purple/40", formats: false, console: false },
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
