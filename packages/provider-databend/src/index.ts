/**
 * The package's entry: the provider record over Databend's manifest and its implementation, which sends SQL over
 * Databend's HTTP query API through the SDK's text transport and the egress service each call hands it, and its
 * function table, the paste reader, the export's typed literal and the plan's two functions its manifest names
 * (./functions).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { DATABEND_FUNCTIONS } from "./functions";
import { databendProviderImpl } from "./provider";

export default defineProvider(manifest, databendProviderImpl(), DATABEND_FUNCTIONS);
