import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** modbus's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("modbus"),
  // No kind declares columns: a point is one value, and what a read answers is a row per point rather
  // than a shape the tree can show under the point itself (#1723).
  columnKinds: [],
  // No kind carries a document. A point's definition is the line the user wrote in their own register
  // map, which is not the device's and is already in front of them (#1723).
  sourceDeclarations: [],
  // No kind carries a definition text: a point is a line in the user's own register map, which is a
  // connection field rather than something the device publishes (#1723).
  implementsReadObjectSource: false,
  declaredKindCount: 4,
  keyBrowserKind: null,
  // A container is one unit id, written as the number the map holds: nothing is prefixed and nothing
  // is derived (#1723).
  containerPathShapes: "prefixes",
  // The same: the encoder can build four read requests and the identification request, and nothing else
  // (#1723).
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // A read carries the protocol's own limits, 125 registers or 2000 bits, and the answer is the whole of
  // what was asked for: there is no page two to ask for (#1723).
  resultPagination: false,
  // The same, and structurally: there is no code here that can build a write (#1723).
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: "no password field: Modbus TCP defines no authentication",
  sendsStatementsToModel: false,
} satisfies EngineCensus;
