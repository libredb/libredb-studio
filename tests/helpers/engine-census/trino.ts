import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** trino's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("trino"),
  columnKinds: ["table", "view", "materialized_view"],
  sourceDeclarations: ["table/sql", "view/sql", "materialized_view/sql", "function/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "prefixes",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
