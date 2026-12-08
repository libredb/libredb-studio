/**
 * The package's entry: the provider record over Trino's manifest, its implementation, which sends SQL over Trino's
 * client protocol through the SDK's text transport and the egress service each call hands it, and its function table,
 * the agent overlay functions and the plan functions its manifest names (./overlay, ./plan).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { openHttpTransport } from "./http-transport";
import { TRINO_FUNCTIONS } from "./overlay";
import { trinoProviderImpl } from "./provider";

export default defineProvider(manifest, trinoProviderImpl(openHttpTransport), TRINO_FUNCTIONS);
