/**
 * The package's entry: the provider record over Prometheus's manifest, its implementation, which reads the Prometheus
 * HTTP API over the SDK's text transport, every socket through the egress service the call hands it, and its function
 * table (`functions.ts`). Built once, so the implementation serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { PROMETHEUS_FUNCTIONS } from "./functions";
import { prometheusProviderImpl } from "./provider";

export default defineProvider(manifest, prometheusProviderImpl(), PROMETHEUS_FUNCTIONS);
