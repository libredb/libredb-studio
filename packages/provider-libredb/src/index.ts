/**
 * The package's entry: the provider record over LibreDB's manifest, its implementation, which opens the store file
 * Studio admitted in this process through the driver the bundle carries, and its function table, the readers and the
 * request functions its manifest names (./functions.ts).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { LIBREDB_FUNCTIONS } from "./functions";
import { libredbProviderImpl } from "./provider";

export default defineProvider(manifest, libredbProviderImpl(), LIBREDB_FUNCTIONS);
