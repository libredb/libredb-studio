/**
 * The InfluxDB directory's entry point (InfluxDB spec I2, I23): the two provider classes, one per query language, and
 * their two builds, which the legacy adapter's open loads from this module for both `influxdb` and `influxdb3`.
 */
import type { LegacyProviderBuild } from "@/lib/db/types";
import { InfluxDBProvider } from "./influxql-provider";
import { InfluxDB3Provider } from "./sql-provider";

export { InfluxDBProvider, InfluxDB3Provider };

/**
 * The `influxdb` provider build, which the legacy adapter's open loads through the generated legacy provider index and
 * calls with the connection's copy, the options, the build context and core's host: it constructs an
 * `InfluxDBProvider`, unconnected. Two type-ids served by one directory, one per query language (InfluxDB spec I2,
 * I23), both read-only whatever the flag says. The execution context decides whether the open proves the principal
 * reads only, for the agent read-only profile.
 */
export const INFLUXDB_LEGACY_PROVIDER: LegacyProviderBuild = (connection, options, context) =>
  new InfluxDBProvider(connection, options, context);

/**
 * The `influxdb3` provider build, which the legacy adapter's open loads through the generated legacy provider index and
 * calls with the connection's copy, the options, the build context and core's host: it constructs an
 * `InfluxDB3Provider`, unconnected. The second type-id of this directory, the SQL one; the execution context decides
 * the same as InfluxDB 1.x's.
 */
export const INFLUXDB3_LEGACY_PROVIDER: LegacyProviderBuild = (connection, options, context) =>
  new InfluxDB3Provider(connection, options, context);
