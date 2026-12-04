/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. etcd's one
 * engine exports its seed check (`seed-check.ts`), named at `/connection/connectionString/seedCheck`. Studio's host
 * calls a function of the table on its server, never through the record.
 */
import { etcdSeedCheck } from "./seed-check";

export const ETCD_FUNCTIONS = Object.freeze({
  etcd: Object.freeze({ seedCheck: etcdSeedCheck }),
});
