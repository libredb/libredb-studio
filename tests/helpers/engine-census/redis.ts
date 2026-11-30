import { REDIS_PASTE_READER } from "@/lib/db/providers/keyvalue/redis-connection-string";
import { REDIS_REDACTION_READER } from "@/lib/db/providers/keyvalue/redis-sql-grammar";
import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** redis's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("redis"),
  columnKinds: ["keyspace"],
  sourceDeclarations: ["function/lua"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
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
  modifiedColumn: { reason: "no column definitions" },
  transactionWrapper: false, // command-line grammar, not SQL (`readsSqlText: false`)
  grammarCoverage: "default",
  sqlTextCoverage: false,
  editableKinds: ["function"],
  cancelsStatements: false,
  egressGuarded: false,
  resultPaginationCase: {},
  containerPathCaller: "src/lib/db/providers/keyvalue/redis.ts",
  budgetSentenceFiles: [],
  createTable: null,
  scriptReadingClass: null,
  keyScan: true,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: { pasteReader: REDIS_PASTE_READER, redactionReader: REDIS_REDACTION_READER },
  connectionStringToggle: false,
  agentBoundaryFiles: [],
} satisfies EngineCensus;
