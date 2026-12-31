/**
 * The storage pool's config for `STORAGE_POSTGRES_URL` (docs/STORAGE.md, PostgreSQL): the connection Studio decides
 * (`@/lib/pg-ssl`) and the options it sets beside it. The provider builds its pool from it, and the boot check
 * (`./url-preflight`) calls it first, so a URL it refuses stops the boot.
 */
import { pgConnection } from "@/lib/pg-ssl";

/**
 * The pool options Studio sets: a URL that sets one of them is refused. Without the connection timeout, a server that
 * accepts a connection and never answers would hold one of the five places for good. It also ends the wait of a request
 * for a free place, and a database that has to wake up may need more than ten seconds.
 */
const POOL_OPTIONS = { max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 30_000 } as const;

export function storagePoolConfig(url: string) {
  return pgConnection("STORAGE_POSTGRES_URL", url, POOL_OPTIONS);
}
