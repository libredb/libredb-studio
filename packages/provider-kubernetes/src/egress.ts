/**
 * The call's socket egress service, as the session's text transport asks it: the SDK's text transport
 * (`createTextTransport`) takes a lookup source, asks it with the origin's host, and dials every socket through the
 * lookup it answered, so every connection the package opens dials through the service, and a session without the
 * service dials nothing.
 *
 * A refusal of the service is Studio's own answer, never the server's, so it reaches the caller as the very object on
 * every path. The service throws its refusal for a literal address it refuses, which the transport's builder throws
 * before any socket exists, and the lookup it answers hands a socket its refusal of a resolved address, which the
 * transport rejects the request with as the very object. Each such error is recorded here, and `isEgressRefusal`
 * answers whether an error is one of them, for as long as the error itself is held. The one error of the
 * answered lookup that is not recorded is the resolver's own: a name no resolver answers is a server that could not be
 * reached, told apart by `syscall === "getaddrinfo"`, the member Node documents on a system error and sets on every
 * `dns.lookup` failure (Bun sets it too), which the transport words as a network failure; a refusal of the service
 * carries no `syscall`.
 *
 * A copy of the S3 package's module of the same rule (itself the Oxia package's), with Kubernetes' name in its
 * sentence.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import type { LookupSource } from "@libredb/provider-sdk/net";
import { DatabaseConfigError } from "./failures";

/** The lookup a socket takes: the service's own type, so this module imports no socket module. */
export type EgressLookup = ReturnType<SocketEgress["lookup"]>;

/** The sentence of a session whose call carries no egress service. */
export const KUBERNETES_NO_EGRESS_SERVICE =
  "This call carries no socket egress service, so the Kubernetes provider dials nothing: Studio's host passes the service on every call.";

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
  if (service === undefined) throw new DatabaseConfigError(KUBERNETES_NO_EGRESS_SERVICE);
  return service;
}

/** The text transport's lookup source over `service`: `egressLookup` for each host the transport asks for. */
export function egressLookupSource(service: SocketEgress): LookupSource {
  return (host) => egressLookup(service, host);
}

/**
 * The lookup the sockets that dial `host` take, from `service`, every refusal of the service recorded.
 *
 * @throws The service's own refusal of a literal address, as the very object.
 */
function egressLookup(service: SocketEgress, host: string): EgressLookup {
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
