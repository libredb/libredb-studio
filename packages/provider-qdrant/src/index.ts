/**
 * The package's entry: the provider record over Qdrant's manifest and its implementation, which reads Qdrant's REST API
 * over the SDK's text transport, every socket through the egress service the call hands it. Built once, so the
 * implementation's limiter table serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { qdrantProviderImpl } from "./provider";

export default defineProvider(manifest, qdrantProviderImpl());
