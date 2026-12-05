/**
 * The call's socket egress service, as every transport of the package asks it: every socket the package opens, to the
 * BigQuery API, to an emulator or to a credential endpoint, dials through the lookup the service answered for the
 * origin's host, and a call without the service dials nothing. A copy of the InfluxDB package's module with BigQuery's
 * sentence, since a package imports nothing of another's.
 *
 * A refusal of the service is Studio's own answer, never the server's, so it reaches the caller as the very object on
 * every path. The service throws its refusal for a literal address it refuses, before any socket, and the lookup it
 * answers hands a socket its refusal of a resolved address, which the SDK's transport rejects the request with as the
 * very object. Each such error is recorded here, so the package's error reading passes it on while every other
 * value it does not know becomes a fixed sentence. The one error of the answered lookup that is not recorded is the
 * resolver's own: a name no resolver answers is a server that could not be reached, told apart by
 * `syscall === "getaddrinfo"`, the member Node documents on a system error and sets on every `dns.lookup` failure (Bun
 * sets it too), which the transport words as a network failure; a refusal of the service carries no `syscall`.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "./errors";

/** The lookup a socket takes: the service's own type, so this module imports no socket module. */
export type EgressLookup = ReturnType<SocketEgress["lookup"]>;

/** The sentence of a call whose context carries no egress service. */
export const BIGQUERY_NO_EGRESS_SERVICE =
  "This call carries no socket egress service, so the BigQuery provider dials nothing: Studio's host passes the service on every call.";

/** The service's refusals, each an Error; a refusal that is no Error is not kept. */
const refusals = new WeakSet<Error>();

/** Whether `error` is a refusal of the call's egress service, which passes on as the very object. */
export function isEgressRefusal(error: unknown): error is Error {
  return error instanceof Error && refusals.has(error);
}

function record(error: unknown): void {
  if (error instanceof Error) refusals.add(error);
}

/** Whether a lookup's error is the resolver's own failure (`dns.lookup` sets `syscall: "getaddrinfo"`). */
function isResolverError(error: Error): boolean {
  return (error as { syscall?: unknown }).syscall === "getaddrinfo";
}

/**
 * The call's egress service, refused by name when the context carries none, before any transport is built.
 *
 * @throws {DatabaseConfigError} When the call carries no egress service.
 */
export function requireEgress(service: SocketEgress | undefined): SocketEgress {
  if (service === undefined) throw new DatabaseConfigError(BIGQUERY_NO_EGRESS_SERVICE);
  return service;
}

/**
 * The lookup the socket that dials `host` takes, from `service`, every refusal of the service recorded.
 *
 * @throws The service's own refusal of a literal address, as the very object.
 */
export function egressLookup(service: SocketEgress, host: string): EgressLookup {
  let answered: EgressLookup;
  try {
    answered = service.lookup(host);
  } catch (error) {
    record(error);
    throw error;
  }
  return ((hostname: string, options: unknown, callback: (error: Error | null, ...rest: unknown[]) => void) =>
    (answered as (...args: unknown[]) => void)(hostname, options, (error: Error | null, ...rest: unknown[]) => {
      if (error && !isResolverError(error)) record(error);
      callback(error, ...rest);
    })) as EgressLookup;
}
