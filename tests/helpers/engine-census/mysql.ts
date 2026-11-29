import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** mysql's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("mysql"),
  columnKinds: ["table", "view"],
  // The MySQL branch only. MariaDB's two extra kinds are asserted separately, because an
  // unconnected provider cannot show them.
  sourceDeclarations: [
    "table/mysql",
    "view/mysql",
    "procedure/mysql",
    "function/mysql",
    "trigger/mysql",
    "event/mysql",
  ],
  implementsReadObjectSource: true,
  declaredKindCount: 6,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,optimize,check", tree: "analyze+vacuum(optimize)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
