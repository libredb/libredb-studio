import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** firestore's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED: `census` is a well-formed project id, and the constructor reads no credential and
  // opens nothing; the credential is resolved at connect, which no census reaches.
  connection: unconnected("firestore"),
  // A collection's columns are `__name__` and the fields a 20-document sample shows; a document opens its Source tab.
  columnKinds: ["collection"],
  // The key-browser kind: a document opens in its Source tab as JSON (data, the REST document, its subcollections).
  sourceDeclarations: ["document/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: "document",
  // No container level at all: collections are object rows and deeper paths are Keys panel levels.
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // One statement is one request, and its own `prepareQuery` hands the text on with `offset: 0`: a page is the
  // statement's own `.limit(n)` and `.startAfter(...)`, which the user writes (Firestore spec 3.4).
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal:
    "a password field and no user field: the service-account key is the whole credential, and a user is ignored",
  sendsStatementsToModel: false,
  // One aggregation statement of the console's subset, which the user runs from the tab it is written into.
  tableCount: 'db.collection("Order\\"Items").count()',
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  // A document store (Firestore spec 3.3): documents carry their own fields, so there is no column definition.
  modifiedColumn: {
    reason: "A document store keeps no schema, so there is no column definition to change.",
  },
  transactionWrapper: false, // one read-only query chain, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  grammarCoverage: "default",
  // A JavaScript-shaped query chain, not SQL text.
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: this version reads only, whatever `readOnly` says,
  // which docs/providers/firestore.md names under "Object edit (#789)".
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: null,
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: true,
  keyScanLevels: true,
  // Firestore speaks HTTPS to the fixed origin firestore.googleapis.com through the shared transport,
  // and its form has no host, port or SSL panel, so an SSL mode is read by nothing.
  sslPanelWithheld: true,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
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
  sshTunnelRefusal:
    "Firestore does not run through an SSH tunnel: every request goes over TLS to Google's API hosts, and a tunnel forwards one address of the several the provider reaches. Turn the tunnel off.",
  exportNonFinite: null,
  unservedAgentOffers: [],
  declaresInlineRowEdit: false,
  exportHooks: [],
  exportDdlOverrides: {},
  exportBinaryLiteral: "binaryStandardHex",
  sqlWritingModules: [],
  refusedConnectionFields: null,
  credentialWarningKinds: null,
  consoleRefusal: "refusal and bound",
  editorLanguage: { id: "firestore", accent: "border-hue-pink-alt/40", formats: false, console: false },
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
