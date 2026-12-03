/**
 * The call's socket egress service, as the dial asks it: the one socket the package opens dials through the lookup the
 * service answered for its host, and a call without the service dials nothing.
 *
 * A refusal of the service is Studio's own answer, never the device's, so it reaches the caller as the very object.
 * The service throws its refusal for a literal address it refuses, before any socket, and the lookup it answers hands
 * a socket its refusal of a resolved address. Each such error is recorded (`isEgressRefusal`), so the dial passes it
 * on while every other socket failure becomes the fixed sentence of a device that could not be reached. The one error
 * of the answered lookup that is not recorded is the resolver's own: a name no resolver answers is a device that could
 * not be reached, told apart by `syscall === "getaddrinfo"`, the member Node documents on a system error and sets on
 * every `dns.lookup` failure (Bun sets it too); a refusal of the service carries no `syscall`.
 *
 * Link-local and metadata addresses are refused by the host's service for every package call, so the legacy dial's
 * own `refusesLinkLocal` has no counterpart here.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "./kinds";

/** The lookup a socket takes: the service's own type, so this module imports no socket module. */
export type EgressLookup = ReturnType<SocketEgress["lookup"]>;

/** The refusal of a call handed no egress service: no socket is opened without the address Studio's rule answers. */
export const NETCONF_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so the device is not dialled: Studio's host hands one on every call.";

const EGRESS_REFUSALS = new WeakSet<Error>();

/** Whether `error` is a refusal of the egress service, which the dial passes on as the very object. */
export function isEgressRefusal(error: unknown): error is Error {
  return error instanceof Error && EGRESS_REFUSALS.has(error);
}

/** Whether a lookup's error is the resolver's own failure (`dns.lookup` sets `syscall: "getaddrinfo"`). */
function isResolverError(error: Error): boolean {
  return (error as { syscall?: unknown }).syscall === "getaddrinfo";
}

/**
 * The lookup the socket that dials `host` takes, from `service`, every refusal of the service recorded. `host` is the
 * host exactly as the socket is handed it.
 *
 * @throws {DatabaseConfigError} When the call carries no egress service, before any socket.
 * @throws The service's own refusal of a literal address, as the very object.
 */
export function egressLookup(service: SocketEgress | undefined, host: string): EgressLookup {
  if (service === undefined) throw new DatabaseConfigError(NETCONF_NO_EGRESS_SERVICE);
  let answered: EgressLookup;
  try {
    answered = service.lookup(host);
  } catch (error) {
    if (error instanceof Error) EGRESS_REFUSALS.add(error);
    throw error;
  }
  return ((hostname: string, options: unknown, callback: (error: Error | null, ...rest: unknown[]) => void) =>
    (answered as (...args: unknown[]) => void)(hostname, options, (error: Error | null, ...rest: unknown[]) => {
      if (error && !isResolverError(error)) EGRESS_REFUSALS.add(error);
      callback(error, ...rest);
    })) as EgressLookup;
}
