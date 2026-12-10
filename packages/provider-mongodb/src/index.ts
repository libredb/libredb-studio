/**
 * The package's entry: the provider record over MongoDB's manifest, its implementation, which runs the session's
 * commands, the tree, Source, maintenance, the panels and the agent's bounded read, the driver loaded only when a call
 * needs a connection (`wire.ts`), and its function table (`functions.ts`): the command redaction reader and the
 * dialect's request functions.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { MONGODB_FUNCTIONS } from "./functions";
import { mongodbProviderImpl } from "./provider";

export default defineProvider(manifest, mongodbProviderImpl(), MONGODB_FUNCTIONS);
