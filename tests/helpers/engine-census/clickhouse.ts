import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** clickhouse's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("clickhouse"),
  columnKinds: ["table", "view", "materialized_view", "dictionary"],
  sourceDeclarations: ["table/sql", "view/sql", "materialized_view/sql", "dictionary/sql", "function/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 5,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,optimize", tree: "analyze+vacuum(optimize)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
