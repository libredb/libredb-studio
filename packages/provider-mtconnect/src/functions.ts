/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. MTConnect's
 * one engine exports the request the tree click and Generate Query write (`requests.ts`), named at both of the dialect
 * row's request function slots, and the reader of mtconnectread's text request form (`language.ts`). Studio's host
 * calls a function of the table on its server, never through the record.
 */
import { readMtconnectAgentRequest } from "./language";
import { mtconnectCurrentRequest } from "./requests";

export const MTCONNECT_FUNCTIONS = Object.freeze({
  mtconnect: Object.freeze({
    mtconnectTreeRequest: mtconnectCurrentRequest,
    mtconnectAgentRequest: readMtconnectAgentRequest,
  }),
});
