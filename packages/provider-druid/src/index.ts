/**
 * The package's entry: the provider record over Apache Druid's manifest, its implementation, which sends Druid SQL
 * over the Router's or the Broker's HTTP endpoint through the SDK's request and the egress service each call hands it,
 * and its function table, the agent overlay functions and the plan functions its manifest names (./overlay, ./plan).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { openHttpTransport } from "./http-transport";
import { DRUID_FUNCTIONS } from "./overlay";
import { druidProviderImpl } from "./provider";

export default defineProvider(manifest, druidProviderImpl(openHttpTransport), DRUID_FUNCTIONS);
