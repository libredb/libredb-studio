/**
 * The package's entry: the provider record over SNMP's manifest, its implementation, which reaches one SNMPv2c agent
 * per session over UDP at the address each open's egress service answers, and its function table (`functions.ts`):
 * the tree click's request and the reader of snmpget's requests.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { SNMP_FUNCTIONS } from "./functions";
import { snmpProviderImpl } from "./provider";

export default defineProvider(manifest, snmpProviderImpl(), SNMP_FUNCTIONS);
