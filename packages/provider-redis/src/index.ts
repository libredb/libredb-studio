/**
 * The package's entry: the provider record over Redis's manifest, its implementation, which runs one command per run
 * on the session's client and the agent's reads on connections of their own, the driver loaded only when a call needs
 * a connection (`wire.ts`), and its function table (`functions.ts`): the command redaction reader.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { REDIS_FUNCTIONS } from "./functions";
import { redisProviderImpl } from "./provider";

export default defineProvider(manifest, redisProviderImpl(), REDIS_FUNCTIONS);
