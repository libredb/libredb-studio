/**
 * The package's entry: the provider record over SQL Server's manifest, its implementation, which serves the legacy
 * provider's session over the `mssql` driver through the egress service each call hands it, and its function table,
 * the agent overlay functions its manifest names (./overlay).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { MSSQL_FUNCTIONS } from "./overlay";
import { mssqlProviderImpl } from "./provider";

export default defineProvider(manifest, mssqlProviderImpl(), MSSQL_FUNCTIONS);
