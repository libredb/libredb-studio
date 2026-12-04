/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. etcd's one
 * engine exports its seed check (`seed-check.ts`), named at `/connection/connectionString/seedCheck`, the confirmation
 * reader of etcdctl (`confirmation.ts`) and the reader of its text request form (`language.ts`). Studio's host calls a
 * function of the table on its server, never through the record.
 */
import { etcdConfirmation } from "./confirmation";
import { readEtcdAgentRequest } from "./language";
import { etcdSeedCheck } from "./seed-check";

export const ETCD_FUNCTIONS = Object.freeze({
  etcd: Object.freeze({ seedCheck: etcdSeedCheck, etcdConfirmation, etcdAgentRequest: readEtcdAgentRequest }),
});
