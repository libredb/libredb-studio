import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** mongodb's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("mongodb"),
  columnKinds: ["collection", "view"],
  sourceDeclarations: ["view/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 2,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,vacuum,check", tree: "analyze+vacuum(vacuum)", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
