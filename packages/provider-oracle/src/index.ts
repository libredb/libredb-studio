/**
 * The package's entry: the provider record over Oracle's manifest, its implementation, which serves the legacy
 * provider's session over node-oracledb in Thin mode, or in Thick mode where ORACLE_CLIENT_LIB_DIR names a directory,
 * and its function table, the agent overlay functions its manifest
 * names (./overlay).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { ORACLE_FUNCTIONS } from "./overlay";
import { oracleProviderImpl } from "./provider";

export default defineProvider(manifest, oracleProviderImpl(), ORACLE_FUNCTIONS);
