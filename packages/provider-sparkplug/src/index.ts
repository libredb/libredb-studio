/**
 * The package's entry: the provider record over Sparkplug B's manifest and its implementation, which dials the broker
 * over TCP or TLS through the egress service each call hands it.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { sparkplugProviderImpl } from "./provider";

export default defineProvider(manifest, sparkplugProviderImpl());
