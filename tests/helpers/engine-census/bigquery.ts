import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** bigquery's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("bigquery"),
  columnKinds: ["table", "view", "materialized_view"],
  sourceDeclarations: [],
  implementsReadObjectSource: false,
  declaredKindCount: 3,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM c0.`Order"Items`;',
  migrationColumnGrammar: ["ADD COLUMN `extra` integer;", "DROP COLUMN `old`;"],
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: {
    reason: "BigQuery widens a column with ALTER COLUMN ... SET DATA TYPE only along its coercion rules",
  },
  transactionWrapper: false, // the provider declares no transactions
  grammarCoverage: "established",
  sqlTextCoverage: true,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: object edit is not implemented in this version.
  editableKinds: [],
  cancelsStatements: false,
  egressGuarded: true,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/bigquery/index.ts",
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  objectModelVariants: { "server level": "refused", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: {},
  connectionStringToggle: false,
  agentBoundaryFiles: [],
} satisfies EngineCensus;
