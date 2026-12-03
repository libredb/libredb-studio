/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. SNMP's one
 * engine exports the reader of snmpget's text request form (`language.ts`). Studio's host calls a function of the table
 * on its server, never through the record.
 */
import { readSnmpAgentRequest } from "./language";

export const SNMP_FUNCTIONS = Object.freeze({
  snmp: Object.freeze({
    snmpAgentRequest: readSnmpAgentRequest,
  }),
});
