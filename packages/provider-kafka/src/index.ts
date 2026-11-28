/**
 * The package's entry: the provider record over Kafka's manifest and its implementation, whose client is built on the
 * real library, loaded once for the process by the adapter's `loadPlatformatic`.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { createPlatformaticClient, loadPlatformatic } from "./platformatic-client";
import { kafkaProviderImpl } from "./provider";

export default defineProvider(
  manifest,
  kafkaProviderImpl(async (options) => createPlatformaticClient(options, await loadPlatformatic())),
);
