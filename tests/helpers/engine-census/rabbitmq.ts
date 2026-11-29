import { rabbitmqConnection } from "../rabbitmq-connection";
import type { EngineCensus } from "./index";

/** rabbitmq's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // The shared test connection: the constructor validates nothing and opens nothing.
  connection: rabbitmqConnection(),
  // One kind with columns: a stream, whose columns are the fixed shape of a read result.
  columnKinds: ["stream"],
  // Three kinds, each a document of labelled JSON parts.
  sourceDeclarations: ["stream/json", "queue/json", "exchange/json"],
  implementsReadObjectSource: true,
  declaredKindCount: 3,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
} satisfies EngineCensus;
