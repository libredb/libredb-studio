/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. SNMP's one
 * engine exports the request the tree click and Generate Query write (`requests.ts`), named at both of the dialect
 * row's request function slots, and the reader of snmpget's text request form (`language.ts`). Studio's host calls a
 * function of the table on its server, never through the record.
 */
import { readSnmpAgentRequest } from "./language";
import { snmpTreeRequest } from "./requests";

export const SNMP_FUNCTIONS = Object.freeze({
  snmp: Object.freeze({
    snmpTreeRequest,
    snmpAgentRequest: readSnmpAgentRequest,
  }),
});
