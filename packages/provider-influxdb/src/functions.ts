/**
 * The record's function table: per engine, the functions its manifest names. InfluxDB 3 names the four catalog
 * composers of its agent overlay (`overlay.ts`); the influxdb engine names none yet.
 */
import { catalogColumns, catalogIndexes, catalogRelations, catalogStatistics } from "./overlay";

export const INFLUX_FUNCTIONS = {
  influxdb3: { catalogColumns, catalogRelations, catalogIndexes, catalogStatistics },
};
