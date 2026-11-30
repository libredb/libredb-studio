import { MSSQL_CREATE_TABLE } from "@/lib/db/providers/sql/mssql-create-table";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** mssql's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("mssql"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["view/sql", "procedure/sql", "function/sql", "trigger/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 7,
  keyBrowserKind: null,
  containerPathShapes: "prefixes",
  maintenanceSurface: { tabs: "analyze,optimize", tree: "analyze+vacuum(optimize)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  // COUNT answers an int on SQL Server and overflows past 2,147,483,647 rows.
  tableCount: 'SELECT COUNT_BIG(*) AS row_count\nFROM c0.c1.[Order"Items];',
  migrationColumnGrammar: ["ADD [extra] integer;", "DROP COLUMN [old];"],
  foreignKeyGrammar: "key-follows-in-an-alter",
  modifiedColumn: "has-own-branch",
  transactionWrapper: "BEGIN TRANSACTION;",
  grammarCoverage: "established",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/sql/mssql.ts",
  budgetSentenceFiles: ["src/lib/db/providers/sql/mssql.ts"],
  createTable: MSSQL_CREATE_TABLE,
  scriptReadingClass: "go-batches",
  keyScan: false,
  objectModelVariants: { "server level": "refused", "agent profile": "same" },
} satisfies EngineCensus;
