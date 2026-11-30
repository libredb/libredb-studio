import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** influxdb3's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  connection: unconnectedWithoutUser("influxdb3"),
  // One kind each: a measurement, whose columns are its time, tag keys and field keys, and an InfluxDB 3 table, whose
  // columns are its information-schema columns (InfluxDB spec I11, R16).
  columnKinds: ["table"],
  // No kind has a source in v1 (InfluxDB spec I11): a measurement and an InfluxDB 3 table are listed and described,
  // and neither provider implements readObjectSource.
  sourceDeclarations: [],
  implementsReadObjectSource: false,
  declaredKindCount: 1,
  keyBrowserKind: null,
  // No container level (R16): its tables are top-level objects of the session database, the Qdrant shape.
  containerPathShapes: "absent",
  // Neither offers maintenance (InfluxDB spec I1): both declare `supportsMaintenance: false`.
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: true,
} satisfies EngineCensus;
