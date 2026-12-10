/**
 * The package's entry: the provider record over DuckDB's manifest, its implementation, which serves the legacy
 * provider's session over `@duckdb/node-api`, and its function table, the agent overlay functions and the plan
 * functions its manifest names (./overlay, ./plan).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { DUCKDB_FUNCTIONS } from "./overlay";
import { duckdbProviderImpl } from "./provider";

export default defineProvider(manifest, duckdbProviderImpl(), DUCKDB_FUNCTIONS);
