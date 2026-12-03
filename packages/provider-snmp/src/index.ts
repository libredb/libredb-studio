/**
 * The package's entry: the provider record over SNMP's manifest and its implementation, which reaches one SNMPv2c
 * agent per session over UDP at the address each open's egress service answers.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { snmpProviderImpl } from "./provider";

export default defineProvider(manifest, snmpProviderImpl());
