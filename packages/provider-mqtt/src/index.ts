/**
 * The package's entry: the provider record over MQTT's manifest and its implementation, which dials the broker over
 * TCP or TLS through the egress service each call hands it.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { mqttProviderImpl } from "./provider";

export default defineProvider(manifest, mqttProviderImpl());
