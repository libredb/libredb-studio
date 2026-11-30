import { POSTGRES_CREATE_TABLE } from "@/lib/db/providers/sql/postgres-create-table";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** postgres's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("postgres"),
  columnKinds: ["table", "view", "materialized_view", "sequence"],
  sourceDeclarations: ["view/pgsql", "materialized_view/pgsql", "function/pgsql", "procedure/pgsql", "trigger/pgsql"],
  implementsReadObjectSource: true,
  declaredKindCount: 7,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,vacuum,reindex", tree: "analyze+vacuum(vacuum)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: 'SELECT COUNT(*) AS row_count\nFROM c0."Order""Items";',
  migrationColumnGrammar: ['ADD COLUMN "extra" integer;', 'DROP COLUMN "old";'],
  foreignKeyGrammar: "key-follows-in-an-alter",
  modifiedColumn: "has-own-branch",
  transactionWrapper: "BEGIN;",
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: ["function", "procedure"],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/postgres.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/postgres.ts"],
  createTable: POSTGRES_CREATE_TABLE,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  objectModelVariants: { "server level": "differs", "agent profile": "same" },
} satisfies EngineCensus;
