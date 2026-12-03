/**
 * The package's entry: the provider record over OPC UA's manifest, its implementation, which reads an OPC UA server
 * over the library's eight read services, every socket through the egress service the call hands it, and its function
 * table (`functions.ts`): the seed check of its read roots. The entry holds the record, the manifest and the function
 * table; the OPC UA library and the hostname guard load on the first session the implementation opens (`provider.ts`,
 * the boot budget rule of build-steps.mjs). Built once, so the wire is loaded once per process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { OPCUA_FUNCTIONS } from "./functions";
import { opcuaProviderImpl } from "./provider";

export default defineProvider(manifest, opcuaProviderImpl(), OPCUA_FUNCTIONS);
