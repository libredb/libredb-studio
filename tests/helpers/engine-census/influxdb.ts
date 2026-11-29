import { unconnected } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** influxdb's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // No field beyond UNCONNECTED (InfluxDB spec 3.3), and no user on influxdb3, which core refuses: both constructors
  // validate nothing and open nothing; the connection's rules run in connect(), which no census reaches.
  connection: unconnected("influxdb"),
  // One kind each: a measurement, whose columns are its time, tag keys and field keys, and an InfluxDB 3 table, whose
  // columns are its information-schema columns (InfluxDB spec I11, R16).
  columnKinds: ["measurement"],
  // No kind has a source in v1 (InfluxDB spec I11): a measurement and an InfluxDB 3 table are listed and described,
  // and neither provider implements readObjectSource.
  sourceDeclarations: [],
  implementsReadObjectSource: false,
  declaredKindCount: 1,
  keyBrowserKind: null,
  // Its one level is the database (InfluxDB spec I11), checked in influxql-provider.ts.
  containerPathShapes: "exact",
  // Neither offers maintenance (InfluxDB spec I1): both declare `supportsMaintenance: false`.
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  resultPagination: false,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
} satisfies EngineCensus;
