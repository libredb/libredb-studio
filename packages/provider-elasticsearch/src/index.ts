/**
 * The package's entry: the provider record over the manifest of its two engines, Elasticsearch and OpenSearch; its one
 * implementation, which picks the product by the engine each open names and sends every statement and every
 * management read over the SDK's text transport, through the egress service each call hands it; and its function
 * table, the agent overlay functions its manifest names for each engine (./overlay).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { SearchHttpTransport } from "./http-transport";
import { SEARCH_FUNCTIONS } from "./overlay";
import { searchProviderImpl } from "./provider";

export default defineProvider(
  manifest,
  searchProviderImpl((dialect, endpoint, lookup) => new SearchHttpTransport(dialect, endpoint, lookup)),
  SEARCH_FUNCTIONS,
);
