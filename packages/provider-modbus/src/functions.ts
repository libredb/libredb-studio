/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Modbus's one
 * engine exports the reader of modbusread's text request form (`language.ts`) and its dialect's request function
 * (`requests.ts`), which the manifest names at both the tree click's and Generate Query's slot. Studio's host calls a
 * function of the table on its server, never through the record.
 */
import { readModbusAgentRequest } from "./language";
import { modbusTreeRequest } from "./requests";

export const MODBUS_FUNCTIONS = Object.freeze({
  modbus: Object.freeze({
    modbusAgentRequest: readModbusAgentRequest,
    modbusTreeRequest,
  }),
});
