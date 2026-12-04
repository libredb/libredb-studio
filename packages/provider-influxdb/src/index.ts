/**
 * The package's entry: the provider record over InfluxDB's manifest, which declares two engines, `influxdb` and
 * `influxdb3`, and its implementation, which reads each engine's routes over the SDK's text transport, every socket
 * through the egress service the call hands it, and chooses the engine's session at the open, and its function table
 * (`functions.ts`): InfluxQL's two readers and its dialect's two request functions, and InfluxDB 3's agent catalog
 * composers. Built once, so the implementation's limiter tables serve every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { INFLUX_FUNCTIONS } from "./functions";
import { influxdbProviderImpl } from "./provider";

export default defineProvider(manifest, influxdbProviderImpl(), INFLUX_FUNCTIONS);
