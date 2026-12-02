/**
 * The package's entry: the provider record over Weaviate's manifest and its implementation, which reads Weaviate's
 * REST API, and below 1.39.7 its GraphQL read, over the SDK's text transport, every socket through the egress service
 * the open hands it. Built once, so the implementation's limiter table serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { weaviateProviderImpl } from "./provider";

export default defineProvider(manifest, weaviateProviderImpl());
