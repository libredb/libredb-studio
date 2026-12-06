/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Databend's one
 * engine exports its paste reader (./paste) under `pasteReader`, the name its `connection.connectionString.paste.reader`
 * states. The SDK refuses a table holding a name the manifest states at no slot. Studio's host calls a function of the
 * table on its server, never through the record.
 */
import { pasteReader } from "./paste";

export const DATABEND_FUNCTIONS = Object.freeze({
  databend: Object.freeze({ pasteReader }),
});
