import { DatabaseConfigError } from "@/lib/db/errors";
import type { DatabaseType } from "@/lib/types";

/**
 * The body's `catalog`: the database a request runs in on a server-level connection (#1530). Beside
 * the connection, since a managed one's fields are discarded, and not `database`, which is Redis's.
 */
export function requestCatalog(body: Record<string, unknown>): string | undefined {
  const catalog = body.catalog;
  if (catalog === undefined) return undefined;
  if (typeof catalog !== "string" || catalog.trim() === "") {
    throw new DatabaseConfigError(`"catalog" must be a non-empty string naming a database`);
  }
  return catalog;
}

/**
 * Refuses a walk over every container of a server-level connection (#1530): it would open every database. It reads
 * the tree target's `wholeServer` (src/lib/api/session-target.ts); a provider package's session reaches no other
 * database, its record offering no catalog session.
 */
export function assertNotWholeServer(target: { wholeServer(): DatabaseType | null }): void {
  const type = target.wholeServer();
  if (type !== null) {
    throw new DatabaseConfigError(
      `This ${type} connection reaches every database on its server: name the containers to read`,
      type,
    );
  }
}
