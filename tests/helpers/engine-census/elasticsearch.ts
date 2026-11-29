import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** elasticsearch's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnected("elasticsearch"),
  // One declaration constant serves elasticsearch and opensearch, so their two values always move together.
  columnKinds: ["index", "alias", "stream"],
  // One declaration constant serves elasticsearch and opensearch, so their two values always move together.
  sourceDeclarations: ["pipeline/json", "template/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 5,
  keyBrowserKind: null,
  containerPathShapes: "absent",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: false,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
