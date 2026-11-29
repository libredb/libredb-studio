import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** qdrant's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // UNCONNECTED without a user, which core refuses (vector-family spec 6.2): the constructor validates nothing and
  // opens nothing.
  connection: unconnectedWithoutUser("qdrant"),
  // One kind, a collection, whose columns are its id, its vectors and its payload fields (vector-family spec 6.3).
  columnKinds: ["collection"],
  // A collection's two-part Source, JSON under the declared language (vector-family spec 6.3).
  sourceDeclarations: ["collection/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 1,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
} satisfies EngineCensus;
