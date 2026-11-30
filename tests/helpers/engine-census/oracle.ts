import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** oracle's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("oracle"),
  columnKinds: ["table", "view", "materialized_view"],
  sourceDeclarations: [
    "table/sql",
    "view/sql",
    "materialized_view/sql",
    "synonym/sql",
    "sequence/sql",
    "package/sql",
    "procedure/sql",
    "function/sql",
    "trigger/sql",
  ],
  implementsReadObjectSource: true,
  declaredKindCount: 9,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,optimize", tree: "analyze+vacuum(optimize)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
