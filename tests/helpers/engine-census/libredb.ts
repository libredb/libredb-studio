import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** libredb's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("libredb"),
  columnKinds: ["table", "collection", "keyspace"],
  sourceDeclarations: [],
  implementsReadObjectSource: false,
  declaredKindCount: 3,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: { reason: "JSON command grammar" },
  transactionWrapper: false, // "a JSON command grammar, not SQL DDL" (the libredb module's `refusal`, in its own words)
  grammarCoverage: "default",
  sqlTextCoverage: true,
  editableKinds: [],
  cancelsStatements: false,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/embedded/libredb.ts",
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: "every-code-semicolon",
  keyScan: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
} satisfies EngineCensus;
