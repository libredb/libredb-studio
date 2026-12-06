/**
 * The call's socket egress service, as the AMQP dial and the management transport ask it: every socket the package
 * opens dials through the lookup the service answered for its host, and a call without the service dials nothing.
 *
 * A refusal of the service is Studio's own answer, never the broker's, so it reaches the caller as the very object on
 * every path. The service throws its refusal for a literal address it refuses, before any socket, and the lookup it
 * answers hands a socket its refusal of a resolved address. Each such error is recorded (`recordEgressRefusal`), so the
 * boundary of `errors.ts` passes it on while every other value it does not know becomes a fixed sentence. The one
 * error of the answered lookup that is not recorded is the resolver's own: a name no resolver answers is a broker that
 * could not be reached, told apart by `syscall === "getaddrinfo"`, the member Node documents on a system error and
 * sets on every `dns.lookup` failure (Bun sets it too); a refusal of the service carries no `syscall`.
 *
 * Link-local and metadata addresses are refused by the host's service for every package call, so the legacy
 * provider's own `refusesLinkLocal` has no counterpart here.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { configError, RABBITMQ_NO_EGRESS_SERVICE, recordEgressRefusal } from "./errors";

/** The lookup a socket takes: the service's own type, so this module imports no socket module. */
export type EgressLookup = ReturnType<SocketEgress["lookup"]>;

/** Whether a lookup's error is the resolver's own failure (`dns.lookup` sets `syscall: "getaddrinfo"`). */
function isResolverError(error: Error): boolean {
  return (error as { syscall?: unknown }).syscall === "getaddrinfo";
}

/**
 * The lookup the socket that dials `host` takes, from `service`, every refusal of the service recorded.
 *
 * @throws {DatabaseConfigError} When the call carries no egress service, before any socket.
 * @throws The service's own refusal of a literal address, as the very object.
 */
export function egressLookup(service: SocketEgress | undefined, host: string): EgressLookup {
  if (service === undefined) throw configError(RABBITMQ_NO_EGRESS_SERVICE);
  let answered: EgressLookup;
  try {
    answered = service.lookup(host);
  } catch (error) {
    if (error instanceof Error) recordEgressRefusal(error);
    throw error;
  }
  return ((hostname: string, options: unknown, callback: (error: Error | null, ...rest: unknown[]) => void) =>
    (answered as (...args: unknown[]) => void)(hostname, options, (error: Error | null, ...rest: unknown[]) => {
      if (error && !isResolverError(error)) recordEgressRefusal(error);
      callback(error, ...rest);
    })) as EgressLookup;
}
