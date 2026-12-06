/**
 * The package's entry: the provider record over BigQuery's manifest and its implementation, which sends GoogleSQL jobs
 * over BigQuery's REST API v2 through the SDK's request and the egress service each call hands it.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { bigqueryProviderImpl } from "./provider";
import { createBigQueryTransport } from "./transport";

export default defineProvider(
  manifest,
  bigqueryProviderImpl((project, creds, socketEgress, metadataEgress, env) =>
    createBigQueryTransport(project, creds, socketEgress, metadataEgress, env),
  ),
);
