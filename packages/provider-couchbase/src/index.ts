/**
 * The package's entry: the provider record over Couchbase's manifest, its implementation, which sends SQL++ and the
 * management reads over the cluster's REST API through the SDK's request and the egress service each call hands it, and
 * its function table, the agent overlay functions, the request functions and the plan functions its manifest names
 * (./overlay, ./requests, ./plan).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { openHttpTransport } from "./http-transport";
import { COUCHBASE_FUNCTIONS } from "./overlay";
import { couchbaseProviderImpl } from "./provider";

export default defineProvider(manifest, couchbaseProviderImpl(openHttpTransport), COUCHBASE_FUNCTIONS);
