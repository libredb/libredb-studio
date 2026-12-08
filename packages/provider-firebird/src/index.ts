/**
 * The package's entry: the provider record over Firebird's manifest, its implementation (./provider), which reaches the
 * session and the driver only on an open, and its function table (./functions).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { FIREBIRD_FUNCTIONS } from "./functions";
import { firebirdProviderImpl } from "./provider";

export default defineProvider(manifest, firebirdProviderImpl, FIREBIRD_FUNCTIONS);
