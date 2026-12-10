/**
 * The package's entry: the provider record over Qdrant's manifest, its implementation, which reads Qdrant's REST API
 * over the SDK's text transport, every socket through the egress service the call hands it, and its function table
 * (`functions.ts`): the reader of qdrantapi's requests and the dialect's two request functions. Built once, so the
 * implementation's limiter table serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { QDRANT_FUNCTIONS } from "./functions";
import { qdrantProviderImpl } from "./provider";

export default defineProvider(manifest, qdrantProviderImpl(), QDRANT_FUNCTIONS);
