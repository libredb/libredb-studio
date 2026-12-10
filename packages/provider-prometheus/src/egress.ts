/**
 * The call's socket egress service, as the session's sender asks it: every socket the package opens dials through the
 * lookup the service answered for the origin's host, and a call without the service dials nothing.
 *
 * A refusal of the service is Studio's own answer, never the server's, so it reaches the caller as the very object on
 * every path. The service throws its refusal for a literal address it refuses, when the transport is built, before
 * any socket; and the lookup it answers hands a socket its refusal of a resolved address, which the SDK's transport
 * rejects the request with as the very object. Neither is a `RequestFailure`, so the HTTP API reader passes it on as
 * it is.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "./kinds";

/** The sentence of a call whose context carries no egress service. */
export const PROMETHEUS_NO_EGRESS_SERVICE =
  "This call carries no socket egress service, so the Prometheus provider dials nothing: Studio's host passes the service on every call.";

/**
 * The call's egress service, refused by name when the context carries none, before any transport is built.
 *
 * @throws {DatabaseConfigError} When the call carries no egress service.
 */
export function requireEgress(service: SocketEgress | undefined): SocketEgress {
  if (service === undefined) throw new DatabaseConfigError(PROMETHEUS_NO_EGRESS_SERVICE);
  return service;
}
