import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** db2's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // Without the shared MongoDB string: the Db2 provider reads a stored connection string at
  // construction and refuses one that is not db2:// (#786), which is the behaviour a census must
  // not have to route around.
  connection: { ...unconnected("db2"), connectionString: undefined },
  columnKinds: ["table", "view", "materialized_query_table"],
  // A module holds routines and has no text of its own to read; an alias and a sequence are rows
  // in the catalog rather than a stored definition (#786).
  sourceDeclarations: ["view/sql", "materialized_query_table/sql", "procedure/sql", "function/sql", "trigger/sql"],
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
