/**
 * The record's function table: per engine, the functions its manifest names. The influxdb engine names the two
 * readers of InfluxQL's language data (`language.ts`), the agent's request reader and the confirmation reader, and
 * its dialect's two request functions (`influxql-generators.ts`), the tree click's and Generate Query's. InfluxDB 3
 * names the four catalog composers of its agent overlay (`overlay.ts`). Studio's host calls a function of the table on
 * its server, never through the record.
 */
import { influxqlSelectQuery, influxqlTableQuery } from "./influxql-generators";
import { influxqlConfirmation, readInfluxqlAgentRequest } from "./language";
import { catalogColumns, catalogIndexes, catalogRelations, catalogStatistics } from "./overlay";

export const INFLUX_FUNCTIONS = {
  influxdb: {
    influxqlAgentRequest: readInfluxqlAgentRequest,
    influxqlConfirmation,
    influxqlTableQuery,
    influxqlSelectQuery,
  },
  influxdb3: { catalogColumns, catalogRelations, catalogIndexes, catalogStatistics },
};
