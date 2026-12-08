/**
 * The package's entry: the provider record over Snowflake's manifest, its implementation, which sends every statement
 * over the SQL API v2 through the SDK's transports and the egress service each call hands it, and its function table,
 * the seed check, the paste reader, the export's typed literal and VECTOR declaration and the plan's two functions its
 * manifest names (./connection).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { SNOWFLAKE_FUNCTIONS } from "./connection";
import { snowflakeProviderImpl } from "./provider";
import { snowflakeProductionDeps } from "./transport";

export default defineProvider(manifest, snowflakeProviderImpl(snowflakeProductionDeps()), SNOWFLAKE_FUNCTIONS);
