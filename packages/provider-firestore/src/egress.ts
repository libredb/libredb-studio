/**
 * The call's socket egress service, as the Firestore client's lanes ask it: every socket the package opens dials
 * through the lookup the service answers for the origin's host (the API lanes through the one it answered when the
 * client was built, each credential lane through its own), and a call without the service dials nothing.
 * Taken from the InfluxDB package's module with Firestore's sentence, since a package imports nothing of another's.
 *
 * A refusal of the service is Studio's own answer, never the server's, so it reaches the caller as the very object on
 * every path. The service throws its refusal for a literal address it refuses, before any socket, and the lookup it
 * answers hands a socket its refusal of a resolved address, which the SDK's transport rejects the request with as the
 * very object. Neither is the package's class nor the transport's failure, so the error table (`errors.ts`) passes
 * each on as it passes every error it does not word, and nothing here records them, unlike InfluxDB's table, which
 * words every value it does not know.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "./kinds";

/** The sentence of a call whose context carries no egress service. */
export const FIRESTORE_NO_EGRESS_SERVICE =
  "This call carries no socket egress service, so the Firestore provider dials nothing: Studio's host passes the service on every call.";

/**
 * The call's egress service, refused by name when the context carries none, before any transport is built.
 *
 * @throws {DatabaseConfigError} When the call carries no egress service.
 */
export function requireEgress(service: SocketEgress | undefined): SocketEgress {
  if (service === undefined) throw new DatabaseConfigError(FIRESTORE_NO_EGRESS_SERVICE);
  return service;
}
