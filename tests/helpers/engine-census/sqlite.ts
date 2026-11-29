import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** sqlite's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("sqlite"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["table/sql", "view/sql", "index/sql", "trigger/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "analyze,reindex", tree: "analyze", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: "no password field: a file opened by path has no principal",
  sendsStatementsToModel: true,
} satisfies EngineCensus;
