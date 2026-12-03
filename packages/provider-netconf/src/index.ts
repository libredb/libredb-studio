/**
 * The package's entry: the provider record over NETCONF's manifest and its implementation, which reaches one device
 * per session over SSH, the driver loaded only when a session opens (`wire.ts`).
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { netconfProviderImpl } from "./provider";

export default defineProvider(manifest, netconfProviderImpl());
