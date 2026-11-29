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
} satisfies EngineCensus;
