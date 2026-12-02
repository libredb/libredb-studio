/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Modbus's one
 * engine exports the reader of modbusread's text request form (`language.ts`). Studio's host calls a function of the
 * table on its server, never through the record.
 */
import { readModbusAgentRequest } from "./language";

export const MODBUS_FUNCTIONS = Object.freeze({
  modbus: Object.freeze({
    modbusAgentRequest: readModbusAgentRequest,
  }),
});
