/**
 * Which failure reaches the user, and dressed as what (issue #1724, specification section 11.2).
 *
 * The legacy table was measured through Studio's route: an address with nobody on it, a port that listens and says
 * nothing, and a missing pin all answered HTTP 500 `INTERNAL_ERROR`, logged "Unhandled error", for facts the network
 * or the settings decided. So this module gives each failure the package class whose SCOPE matches, and the sentence
 * names the device where the dial's own sentence does not:
 *
 *   the device could not be reached, ended the connection
 *   before it was ready, or offers no netconf subsystem   `ConnectionError`      the whole connection
 *   the host key does not match the pin                   `ConnectionError`      the whole connection
 *   the handshake ran out of its own time                 `TimeoutError`         the whole connection
 *   the pin or the key cannot be read, or ssh2 refused
 *   another of the connection's settings                  `DatabaseConfigError`  the settings
 *   the credential was refused                            `AuthenticationError`  the credential
 *   the session ended mid-read, a re-key's host key
 *   mismatch among its endings                            `ConnectionError`      every later read, not this one
 *   the reader refused this message                       `QueryError`           this read alone
 *   a package failure already (a refused field, the
 *   call's timeout or cancel)                             unchanged
 *   anything unnamed                                      raised UNCHANGED       our defect, or Studio's refusal
 *
 * The last row is the one with no conversion, and it is deliberate: a `TypeError` is not a fact about the device, and
 * dressing it as one sends the reader to the device for our own bug; and the egress service's refusal is Studio's own
 * answer, which Studio reads by identity. Each is returned as the SAME OBJECT rather than a copy, so a test can assert
 * it by identity.
 *
 * The device a sentence names is the far end of core's SSH tunnel when the session runs through one, never the tunnel's
 * local forward (`connection-options.ts`).
 */
import { DialError } from "./dial";
import { type Endpoint, named } from "./connection-options";
import { AuthenticationError, ConnectionError, DatabaseConfigError, QueryError, TimeoutError } from "./kinds";
import { XmlReaderError } from "./reader-port";
import { NetconfSessionError } from "./session";

/**
 * The conversion, with the device so a sentence that names no address gains one.
 *
 * `device` is optional because a read failure happens on a session whose address the caller already showed; the dial
 * is the path where the address is the missing half of the sentence.
 */
export function asPackageError(error: unknown, device?: Endpoint): unknown {
  const naming = (message: string): string => (device === undefined ? message : `${named(device)}: ${message}`);
  if (error instanceof DialError) {
    const { failure } = error;
    switch (failure.kind) {
      case "configuration":
        // A setting the operator fixes, not a fact about the device: the pin or the key could not be read, and no
        // packet was sent.
        return new DatabaseConfigError(failure.message);
      case "refused":
        return new AuthenticationError(failure.message);
      case "timeout":
        return new TimeoutError(naming(failure.message));
      case "host-key":
      case "transport":
        // The connection, not the credential: the device at this address could not be used, and for a host key
        // mismatch the handshake stopped before any authentication packet.
        return new ConnectionError(naming(failure.message));
    }
  }
  if (error instanceof NetconfSessionError) {
    // The session is the connection here: this provider holds one, so a session that ended spoils every later read
    // rather than this one.
    return new ConnectionError(naming(error.message));
  }
  if (error instanceof XmlReaderError) {
    // This read alone. The bounds it refused on are the read caps, and the next read of a smaller subtree succeeds on
    // the same session.
    return new QueryError(error.message);
  }
  return error;
}
