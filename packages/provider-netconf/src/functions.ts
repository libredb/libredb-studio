/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. NETCONF's one
 * engine exports the reader of netconfrpc's request form (`language.ts`). Studio's host calls a function of the table
 * on its server, never through the record.
 */
import { readNetconfAgentRequest } from "./language";

export const NETCONF_FUNCTIONS = Object.freeze({
  netconf: Object.freeze({ netconfAgentRequest: readNetconfAgentRequest }),
});
