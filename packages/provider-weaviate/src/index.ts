/**
 * The package's entry: the provider record over Weaviate's manifest, its implementation, which reads Weaviate's REST
 * API, and below 1.39.7 its GraphQL read, over the SDK's text transport, every socket through the egress service the
 * open hands it, and its function table (`functions.ts`): the reader of weaviateapi's requests and the dialect's two
 * request functions. Built once, so the implementation's limiter table serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { WEAVIATE_FUNCTIONS } from "./functions";
import { weaviateProviderImpl } from "./provider";

export default defineProvider(manifest, weaviateProviderImpl(), WEAVIATE_FUNCTIONS);
