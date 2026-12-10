/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. LibreDB's one
 * engine exports libredbkv's two readers under the names its statement language data states, the confirmation reader
 * (confirmation.ts) under `libredbConfirmation` and the agent request reader (agent-request.ts) under
 * `libredbAgentRequest`, and the dialect's request functions (generators.ts), the tree click under `libredbTableQuery`
 * and Generate Command under `libredbSelectQuery`. Its redaction is `none`, so it exports no redaction reader. The SDK
 * refuses a table holding a name the manifest states at no slot. Studio's host calls a function of the table on its
 * server, never through the record.
 */
import { readLibreDBAgentRequest } from "./agent-request";
import { libredbConfirmation } from "./confirmation";
import { libredbSelectQuery, libredbTableQuery } from "./generators";

export const LIBREDB_FUNCTIONS = Object.freeze({
  libredb: Object.freeze({
    libredbConfirmation,
    libredbAgentRequest: readLibreDBAgentRequest,
    libredbTableQuery,
    libredbSelectQuery,
  }),
});
