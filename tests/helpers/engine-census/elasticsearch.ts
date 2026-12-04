import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** elasticsearch's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("elasticsearch"),
  // One declaration constant serves elasticsearch and opensearch, so their two values always move together.
  columnKinds: ["index", "alias", "stream"],
  // One declaration constant serves elasticsearch and opensearch, so their two values always move together.
  sourceDeclarations: ["pipeline/json", "template/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 5,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM "Order""Items"',
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // Neither grammar has ALTER at all (measured on Elasticsearch 9.1.4 and OpenSearch
  // 3.8.0), and a mapping's existing field cannot be retyped even outside SQL, so the
  // comment sends the user to a reindex rather than to a statement.
  modifiedColumn: { reason: "reindexing into an index" },
  transactionWrapper: false, // `BEGIN` is not in the grammar (the measured statement list in `elasticsearch-migration-ddl.ts`; docs/providers/elasticsearch.md §9)
  // Established by live probe rather than from a document: their SQL surface is an
  // HTTP endpoint, so the grammar was asked directly (2026-08-19, Elasticsearch 9.1.4
  // and OpenSearch 3.8.0). They disagree about `#` (a line comment on OpenSearch, not
  // in Elasticsearch's grammar at all) and about `[…]` (an identifier quote on
  // OpenSearch, meaningless on Elasticsearch), which is why one provider
  // implementation still needs two rows.
  grammarCoverage: "established",
  // SQL, measured: both answer a POSTed statement with columns and positional rows,
  // and both providers extend SQLBaseProvider. Answering false here would switch the
  // confirmation gate's SQL reading off for text that is SQL.
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: false,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: null,
  budgetSentenceFiles: ["src/lib/db/providers/sql/search/index.ts"],
  createTable: null,
  scriptReadingClass: "plain-backslash",
  keyScan: false,
  keyScanLevels: false,
  sslPanelWithheld: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: {
    profileComposition: "unsupported",
    // Its EXPLAIN answers the engine's own plan text, which no explain strategy reads.
    planEstimate: "unsupported",
    planEstimateIsEditorStrategy: false,
    relationReadIsColumnRead: false,
    catalogReadMembers: ["mapRows", "commandShaped"],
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
  // The catalog-only workflows open on Elasticsearch and offer both; it composes no estimating plan and no profile.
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
  // One sentence for the pair, whichever field of it a seed carries.
  seedOnlyRefusals: {
    apiKeyId:
      "apiKeyId and apiKeySecret are Elasticsearch-only. OpenSearch (and every other engine) refuses the pair: nothing here has measured whether OpenSearch's security plugin accepts Authorization: ApiKey, so a seed that carries it is rejected rather than listed as a connection that silently falls back to user/password.",
    apiKeySecret:
      "apiKeyId and apiKeySecret are Elasticsearch-only. OpenSearch (and every other engine) refuses the pair: nothing here has measured whether OpenSearch's security plugin accepts Authorization: ApiKey, so a seed that carries it is rejected rather than listed as a connection that silently falls back to user/password.",
  },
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
