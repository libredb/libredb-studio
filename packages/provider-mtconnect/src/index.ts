/**
 * The package's entry: the provider record over MTConnect's manifest, its implementation, which reads an MTConnect
 * agent's REST interface over the SDK's text transport, every socket through the egress service the open hands it,
 * and its function table (`functions.ts`): the tree click's request and the reader of mtconnectread's requests. Built
 * once, so the implementation's limiter table serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { MTCONNECT_FUNCTIONS } from "./functions";
import { mtconnectProviderImpl } from "./provider";

export default defineProvider(manifest, mtconnectProviderImpl(), MTCONNECT_FUNCTIONS);
