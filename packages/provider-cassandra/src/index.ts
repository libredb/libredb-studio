/**
 * The package's entry: the provider record over Apache Cassandra's manifest, its implementation, which serves the
 * legacy provider's session over cassandra-driver (./provider), and its function table, the agent overlay functions
 * its manifest names (./overlay).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { CASSANDRA_FUNCTIONS } from "./overlay";
import { cassandraProviderImpl } from "./provider";

export default defineProvider(manifest, cassandraProviderImpl(), CASSANDRA_FUNCTIONS);
