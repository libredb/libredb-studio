/**
 * The package's entry: the provider record over Databend's manifest and its implementation, which sends SQL over
 * Databend's HTTP query API through the SDK's text transport and the egress service each call hands it. The manifest
 * names no function at a function table slot, so the record has no function table.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { databendProviderImpl } from "./provider";

export default defineProvider(manifest, databendProviderImpl());
