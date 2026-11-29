import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** duckdb's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("duckdb"),
  columnKinds: ["table", "view"],
  sourceDeclarations: ["table/sql", "view/sql", "sequence/sql", "macro/sql"],
  implementsReadObjectSource: true,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "prefixes",
  maintenanceSurface: { tabs: "analyze,vacuum", tree: "analyze+vacuum(vacuum)", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: "no password field: a file opened by path has no principal",
  sendsStatementsToModel: true,
} satisfies EngineCensus;
