/**
 * The package's entry: the provider record over Modbus's manifest, its implementation, which dials the device over
 * TCP or TLS through the egress service each call hands it, and its function table (`functions.ts`): the reader of
 * modbusread's requests and the dialect's request function. Built once, so the implementation's one pacer serves
 * every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { MODBUS_FUNCTIONS } from "./functions";
import { modbusProviderImpl } from "./provider";

export default defineProvider(manifest, modbusProviderImpl(), MODBUS_FUNCTIONS);
