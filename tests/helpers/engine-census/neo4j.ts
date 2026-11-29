import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** neo4j's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED: the constructor validates nothing and opens nothing (Neo4j spec 6.1).
  connection: unconnected("neo4j"),
  // Two kinds have columns: a node label and a relationship type, whose columns are the property keys the
  // server reports for them (Neo4j spec 4.1). Indexes and constraints describe none.
  columnKinds: ["label", "relationship_type"],
  // No kind has a source in v1 (Neo4j spec 4.1): a label, a relationship type, an index and a constraint are
  // listed and described, and the provider implements no readObjectSource.
  sourceDeclarations: [],
  implementsReadObjectSource: false,
  declaredKindCount: 4,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
