/**
 * The package's entry: the provider record over ClickHouse's manifest, its implementation, which sends SQL over
 * ClickHouse's HTTP interface through the SDK's request and the egress service each call hands it, and its function
 * table, the agent overlay functions and the plan functions its manifest names (./overlay, ./plan).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { openHttpTransport } from "./http-transport";
import { CLICKHOUSE_FUNCTIONS } from "./overlay";
import { clickhouseProviderImpl } from "./provider";

export default defineProvider(manifest, clickhouseProviderImpl(openHttpTransport), CLICKHOUSE_FUNCTIONS);
