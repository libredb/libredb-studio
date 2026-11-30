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
} satisfies EngineCensus;
