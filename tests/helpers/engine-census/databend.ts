import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** databend's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED (design 2.3): the constructor never dials or throws, and the connection's rules,
  // Warehouse's among them, run in connect(), which no census reaches.
  connection: unconnected("databend"),
  // Four kinds, each with columns (design 2.4): a table, a view, a materialized view and a dynamic table.
  columnKinds: ["table", "view", "materialized_view", "dynamic_table"],
  // Every kind has a source (design 2.4), Databend's own SQL text.
  sourceDeclarations: ["table/sql", "view/sql", "materialized_view/sql", "dynamic_table/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  // Two levels, the catalog and the database, each path exactly as deep (design 2.4).
  containerPathShapes: "exact",
  // Its one operation is `kill`, a session's and never an object row's (design 2.4).
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // `LIMIT n OFFSET m` is native, and it inherits `SQLBaseProvider.prepareQuery` (design 2.4).
  resultPagination: true,
  // No test data (design 2.4).
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
