/**
 * The package's entry: the provider record over NETCONF's manifest, its implementation, which reaches one device per
 * session over SSH, the driver loaded only when a session opens (`wire.ts`), and its function table (`functions.ts`):
 * the tree click's request and the reader of netconfrpc's requests.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { NETCONF_FUNCTIONS } from "./functions";
import { netconfProviderImpl } from "./provider";

export default defineProvider(manifest, netconfProviderImpl(), NETCONF_FUNCTIONS);
