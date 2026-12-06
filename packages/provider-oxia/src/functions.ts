/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Oxia's one
 * engine exports the confirmation reader of oxiacli (`confirmation.ts`), the reader of its text request form
 * (`language.ts`) and its dialect's two request functions (`generators.ts`): the tree click's and Generate Command's.
 * Studio's host calls a function of the table on its server, never through the record.
 */
import { oxiaConfirmation } from "./confirmation";
import { oxiaSelectQuery, oxiaTableQuery } from "./generators";
import { readOxiaAgentRequest } from "./language";

export const OXIA_FUNCTIONS = Object.freeze({
  oxia: Object.freeze({
    oxiaAgentRequest: readOxiaAgentRequest,
    oxiaConfirmation,
    oxiaTableQuery,
    oxiaSelectQuery,
  }),
});
