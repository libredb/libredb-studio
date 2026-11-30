import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** milvus's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED (vector-family spec 5.7): the constructor validates nothing and opens nothing.
  connection: unconnected("milvus"),
  // One kind, a collection, whose columns are its fields (vector-family spec 5.3).
  columnKinds: ["collection"],
  // A collection's two-part Source, JSON under the declared language (vector-family spec 5.3).
  sourceDeclarations: ["collection/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 1,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "load,release" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
} satisfies EngineCensus;
