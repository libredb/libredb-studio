/**
 * The package's entry: the provider record over Modbus's manifest and its implementation, which dials the device over
 * TCP or TLS through the egress service each call hands it. Built once, so the implementation's one pacer serves every
 * session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { modbusProviderImpl } from "./provider";

export default defineProvider(manifest, modbusProviderImpl());
