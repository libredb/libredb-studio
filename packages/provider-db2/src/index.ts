/**
 * The package's entry: the provider record over Db2 LUW's manifest, its implementation, which serves the legacy
 * provider's session over db2-node, and its function table, the agent overlay functions its manifest names
 * (./overlay).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { DB2_FUNCTIONS } from "./overlay";
import { db2ProviderImpl } from "./provider";

export default defineProvider(manifest, db2ProviderImpl(), DB2_FUNCTIONS);
