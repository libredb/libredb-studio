import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** libsql's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("libsql"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["table/sql", "view/sql", "index/sql", "trigger/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "reindex", tree: "", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
