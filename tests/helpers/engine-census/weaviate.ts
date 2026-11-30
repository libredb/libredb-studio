import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** weaviate's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnectedWithoutUser("weaviate"),
  columnKinds: ["collection"],
  sourceDeclarations: ["collection/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 1,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: { reason: "declared through Weaviate's own schema API" },
  transactionWrapper: false, // a Weaviate console request, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  grammarCoverage: "default",
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: v1 runs reads only (#1566 spec 4.5), which
  // docs/providers/weaviate.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: null,
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: {},
  connectionStringToggle: false,
  agentBoundaryFiles: [],
} satisfies EngineCensus;
