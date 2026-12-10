/**
 * The package's entry: the provider record over libSQL's manifest, its implementation, which sends SQL over Hrana
 * HTTP through the SDK's request and the egress service each call hands it, and its function table, the agent overlay
 * functions and the plan functions its manifest names (./overlay, ./plan).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { LIBSQL_FUNCTIONS } from "./overlay";
import { libsqlProviderImpl } from "./provider";

export default defineProvider(manifest, libsqlProviderImpl(), LIBSQL_FUNCTIONS);
