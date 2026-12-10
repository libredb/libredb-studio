/**
 * The failures of a read on an open session, and the package class each leaves as: the two rows of `failures.ts`'s
 * table a read can reach, in a module of their own so the record applies them to every read without reaching the dial,
 * which only the driver chunk holds.
 *
 *   the session ended mid-read         `ConnectionError`   the whole session, not this read alone
 *   the reader refused this message    `QueryError`        this read alone
 *   anything else                      unchanged
 */
import { ConnectionError, QueryError } from "./kinds";
import { XmlReaderError } from "./reader-port";
import { NetconfSessionError } from "./session";

/** `error` as a read on an open session leaves it, its sentence passed through `naming` when the session ended. */
export function asReadError(error: unknown, naming: (message: string) => string = (message) => message): unknown {
  if (error instanceof NetconfSessionError) {
    // The session is the connection here: a session that ended spoils every read still on it rather than this one, and
    // the next call opens a new one (`device-link.ts`).
    return new ConnectionError(naming(error.message));
  }
  if (error instanceof XmlReaderError) {
    // This read alone. The bounds it refused on are the read caps, and the next read of a smaller subtree succeeds on
    // the same session.
    return new QueryError(error.message);
  }
  return error;
}
