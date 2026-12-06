/**
 * Login failures of the `netconf` provider (issue #1724), which of them the user is told apart, and how each is
 * decided: by what the package itself observed, never by a sentence a peer wrote.
 *
 * WHY NOT BY TEXT. An error message the library raises can carry text the far end sent, so no message is read to
 * decide a failure's kind, and none is shown. So:
 * - the host key mismatch is the dial's own record, made inside the verifier with both fingerprints (`dial.ts`);
 * - ssh2's own failures carry a `level` the library sets itself, and that is what is read: `client-authentication`
 *   is a refused credential, `client-timeout` a handshake that ran out of time, `client-socket` a socket that failed;
 * - everything else from the library after the dial began, a peer's DISCONNECT, a protocol or a handshake error, is
 *   one fixed sentence, a device that ended the connection before it was ready, with no part of its text;
 * - the key and its passphrase are read by ssh2 inside `connect()`, which throws synchronously before it takes the
 *   socket, so that throw, and only that throw, is sorted by ssh2's own words (`classifyConnectThrow`): no packet has
 *   been read when it is raised, so no peer can have written it.
 *
 * Locally, the two passphrase failures are told apart, MEASURED 2026-10-13 with ssh2 1.17.0, because they are fixed in
 * the local file and not on the device:
 *   no passphrase supplied  `Cannot parse privateKey: Encrypted private OpenSSH key detected, but
 *                            no passphrase given`
 *   wrong passphrase        `Cannot parse privateKey: OpenSSH key integrity check failed -- bad
 *                            passphrase?`
 *
 * Remotely, three different causes collapse into one sentence, and that is kept (decision K-92): a wrong password, an
 * unknown user, and a password offered to a key-only account all end as a refused credential. Telling these apart for
 * the user would also tell them apart for anyone probing accounts, so the provider says one sentence with no detail.
 */

export type LoginFailure =
  | {
      readonly kind: "configuration";
      /**
       * Which thing could not be read, and the two keys are NOT one reason: `key-unreadable` is the connection's
       * private key, which an operator fixes by pasting the whole file; `pin-unreadable` is the device's host key
       * fingerprint, which they fix by pasting the line `ssh-keygen -lf` prints.
       */
      readonly reason:
        | "passphrase-missing"
        | "passphrase-wrong"
        | "key-unreadable"
        | "pin-unreadable"
        | "settings-refused";
      readonly message: string;
    }
  | { readonly kind: "refused"; readonly message: string }
  /** The two fingerprints are fields, so a caller that shows, logs or compares them never parses the sentence. */
  | { readonly kind: "host-key"; readonly message: string; readonly expected: string; readonly seen: string }
  /** The device could not be reached, ended the connection before it was ready, or offers no netconf subsystem. */
  | { readonly kind: "transport"; readonly message: string }
  /** The handshake did not complete within the wait the session's own cap allows. */
  | { readonly kind: "timeout"; readonly message: string };

/** The one sentence every refused credential gets. */
export const REFUSED_SENTENCE = "authentication failed";

/** The sentence of a socket that failed, by connect or after, before the session was ready. */
export const UNREACHABLE_SENTENCE = "the device could not be reached";

/** The sentence of every other library failure before the session was ready, a peer's DISCONNECT among them. */
export const ENDED_SENTENCE = "the device ended the connection before it was ready";

/** The sentence of a handshake that ran out of the time the session's own cap allows. */
export const HANDSHAKE_TIMEOUT_SENTENCE =
  "the device did not complete the SSH handshake and open its netconf subsystem in time";

/** The sentence of a device that refused the netconf subsystem. */
export const NO_SUBSYSTEM_SENTENCE = "this device offers no netconf subsystem on this port";

/** A system error's code the runtime set, `ECONNREFUSED` and its kind, never anything a peer sent. */
const SYSTEM_CODE = /^E[A-Z0-9]+$/;

/**
 * The failure of a socket that could not reach the device: the fixed sentence, with the system error's code when the
 * runtime set one (`ECONNREFUSED`, `ENOTFOUND`), which says which of the platform's reasons it was and quotes nothing
 * a peer wrote.
 */
export function unreachable(error: unknown): LoginFailure {
  const code = (error as { code?: unknown } | null)?.code;
  return {
    kind: "transport",
    message:
      typeof code === "string" && SYSTEM_CODE.test(code) ? `${UNREACHABLE_SENTENCE} (${code})` : UNREACHABLE_SENTENCE,
  };
}

/** The sentence of any other option ssh2 refuses at `connect()`. */
const SETTINGS_REFUSED_SENTENCE = "the SSH library refused this connection's settings, so nothing was sent";

/**
 * Sorts the error ssh2's `connect()` throws synchronously, before it takes the socket, by ssh2's own words: the key or
 * its passphrase could not be read. Any other option ssh2 refuses there it refuses with a plain `Error` (ssh2 1.17.0's
 * `Client.connect` throws `new Error(...)` for each), which is the connection's settings, answered with one fixed
 * sentence. Anything else it throws, a `TypeError` among them, is no fact about the settings and answers null, for the
 * caller to raise unchanged.
 */
export function classifyConnectThrow(error: unknown): LoginFailure | null {
  const text = error instanceof Error ? error.message : "";
  if (text.includes("Encrypted private OpenSSH key detected, but no passphrase given")) {
    return {
      kind: "configuration",
      reason: "passphrase-missing",
      message: "this private key is encrypted and no passphrase was given for it",
    };
  }
  if (text.includes("OpenSSH key integrity check failed")) {
    return {
      kind: "configuration",
      reason: "passphrase-wrong",
      message: "the passphrase does not open this private key",
    };
  }
  if (
    text.startsWith("Cannot parse privateKey") ||
    text === "privateKey value does not contain a (valid) private key"
  ) {
    return {
      kind: "configuration",
      reason: "key-unreadable",
      message: "this private key cannot be read: check that the whole file was pasted",
    };
  }
  if (error instanceof Error && Object.getPrototypeOf(error) === Error.prototype) {
    return { kind: "configuration", reason: "settings-refused", message: SETTINGS_REFUSED_SENTENCE };
  }
  return null;
}

/**
 * Sorts one error the library raised after the dial began, by the `level` ssh2 sets on its own failures and never by
 * the error's text: a refused credential, a handshake that ran out of time, a socket that failed, and otherwise a
 * device that ended the connection before it was ready.
 */
export function classifyLibraryError(error: unknown): LoginFailure {
  const level = (error as { level?: unknown } | null)?.level;
  if (level === "client-authentication") return { kind: "refused", message: REFUSED_SENTENCE };
  if (level === "client-timeout") return { kind: "timeout", message: HANDSHAKE_TIMEOUT_SENTENCE };
  if (level === "client-socket") return unreachable(error);
  return { kind: "transport", message: ENDED_SENTENCE };
}
