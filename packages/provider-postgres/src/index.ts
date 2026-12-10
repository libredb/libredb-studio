/**
 * The package's entry: the provider record over PostgreSQL's manifest, its implementation, which serves the legacy
 * provider's session over the `pg` driver through the egress service each call hands it, and its function table,
 * the agent overlay functions and the plan functions its manifest names (./overlay, ./plan).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { POSTGRES_FUNCTIONS } from "./overlay";
import { postgresProviderImpl } from "./provider";

export default defineProvider(manifest, postgresProviderImpl(), POSTGRES_FUNCTIONS);
