// The extension's own rules for an engine that opens a file on this machine (its engine record's opensLocalFile grant,
// Studio's) rather than reach a server, checked by connection/test and connection/open before the factory builds anything.
// The file is the one the file admission reads (`namedFile`): the connection string, a leading `file:` removed, where the
// record accepts one and it is set, otherwise `database`.
import { isAbsolute } from "node:path";
import { DatabaseConfigError } from "@/lib/db/errors";
import { namedFile } from "@/lib/db/provider-files";
import { type EngineConnection, offersLegacyProvider, servedEngineRecord } from "@/lib/db/server-catalog";
import type { Posture } from "../protocol";

/** What such an engine reads as an in-memory database rather than a path; an absent or empty name means the same. */
const IN_MEMORY = ":memory:";

/**
 * Refuses a file-opening connection in Restricted Mode, where the posture denies external file access, in the
 * workspace-trust words a VS Code user acts on rather than the provider's own; and a relative path, which would
 * resolve against the child's working directory, the extension's own folder, where an update deletes the file. The path
 * is the file the admission reads (`namedFile` in src/lib/db/provider-files.ts), so a name it refuses, one that is not
 * text or a connection string with no file after its scheme, is refused here by its sentence. Each refusal names the
 * connection's type for a legacy provider's record and no provider for a provider package's, as the admission's two
 * forms do.
 *
 * @throws {UnknownProviderError} When the connection's type is absent, not text, or names no engine the child knows,
 * read from the engine records before any rule (`servedEngineRecord`).
 */
export function checkLocalFile(connection: EngineConnection, posture: Posture): void {
  const engine = servedEngineRecord(connection.type);
  if (!engine.grants.opensLocalFile) return;
  const provider = offersLegacyProvider(engine, connection) ? connection.type : undefined;
  const label = engine.displayName;
  if (!posture.allowExternalFileAccess) {
    throw new DatabaseConfigError(
      `Restricted Mode: LibreDB opens no ${label} database until you trust this workspace.`,
      provider,
    );
  }
  const file = namedFile(engine, connection, provider);
  if (file === null || file === IN_MEMORY || isAbsolute(file)) return;
  throw new DatabaseConfigError(
    `Enter the ${label} database file as an absolute path: a relative path resolves inside the extension's own folder, which an update replaces.`,
    provider,
  );
}
