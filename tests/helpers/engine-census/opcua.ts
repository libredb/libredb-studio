import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** opcua's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("opcua"),
  // A node has attributes defined by its type in the server's model, not columns (#1677).
  columnKinds: [],
  // The one kind: a node's value and attributes open in its Source tab, rendered as JSON (#1677).
  sourceDeclarations: ["node/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 1,
  keyBrowserKind: "node",
  // One connection is one server endpoint: there is no container level to shape (#1677).
  containerPathShapes: "absent",
  // Maintenance would be a write, and this provider has no code that can write to a server (#1677).
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // A value read answers one row per node the request named, and a history read carries its own cap,
  // so neither has a second page a panel could ask for (#1677).
  resultPagination: false,
  // Generating test data would be a write, and this provider has no code that can write (#1677).
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
} satisfies EngineCensus;
