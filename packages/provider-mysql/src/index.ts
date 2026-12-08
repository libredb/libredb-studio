/**
 * The package's entry: the provider record over MySQL's manifest, its implementation, which serves the legacy
 * provider's session over the `mysql2` driver through the egress service each call hands it, and its function table,
 * the agent overlay functions and the plan functions its manifest names (./overlay, ./plan).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { MYSQL_FUNCTIONS } from "./overlay";
import { mysqlProviderImpl } from "./provider";

export default defineProvider(manifest, mysqlProviderImpl(), MYSQL_FUNCTIONS);
