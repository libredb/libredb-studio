import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** mtconnect's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("mtconnect"),
  // All three kinds: a data item and a condition each answer value, timestamp and sequence, and an
  // asset answers the fixed shape of an asset read (#1722).
  columnKinds: ["dataitem", "condition", "asset"],
  // The one kind: an asset IS a document, and the document is the XML the agent answered, so the
  // Source tab renders it in `xml` rather than re-encoding it as JSON. A data item and a condition
  // carry no document, so neither declares a source (#1722).
  sourceDeclarations: ["asset/xml"],
  implementsReadObjectSource: true,
  declaredKindCount: 3,
  keyBrowserKind: null,
  // One level, the agent's devices, and a path is the device name exactly as the probe document
  // spells it: nothing is prefixed and nothing is derived (#1722).
  containerPathShapes: "exact",
  // The same: every route this provider sends is a GET (#1722).
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // A read is bounded by bytes and by `count`, and the next page of a stream is the reader's own
  // next request from the sequence the last answer ended at, not a page a panel can ask for (#1722).
  resultPagination: false,
  // The same, and more plainly: every route this provider sends is a GET (#1722).
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: "no password field: the agent reads an unauthenticated HTTP endpoint",
  sendsStatementsToModel: false,
} satisfies EngineCensus;
