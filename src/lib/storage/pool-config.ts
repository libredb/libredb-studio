/**
 * The storage pool's config for `STORAGE_POSTGRES_URL` (docs/STORAGE.md, PostgreSQL): the connection Studio decides
 * (`@/lib/pg-ssl`) and the options it sets beside it. The provider builds its pool from it, and the boot check
 * (`./url-preflight`) calls it first, so a URL it refuses stops the boot.
 */
import { pgConnection } from "@/lib/pg-ssl";

/** The pool options Studio sets: a URL that sets one of them is refused. */
const POOL_OPTIONS = { max: 5, idleTimeoutMillis: 30000 } as const;

export function storagePoolConfig(url: string) {
  return pgConnection("STORAGE_POSTGRES_URL", url, POOL_OPTIONS);
}
