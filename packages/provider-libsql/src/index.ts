/**
 * The package's entry: the provider record over libSQL's manifest and its implementation, which sends SQL over Hrana
 * HTTP through the SDK's request and the egress service each call hands it.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { libsqlProviderImpl } from "./provider";

export default defineProvider(manifest, libsqlProviderImpl());
