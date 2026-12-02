/**
 * The call's socket egress service, as the gRPC channel asks it: the SDK's channel (`openGrpcChannel`) takes a lookup
 * source, asks it once with the target's bare host when it opens, and dials only addresses the lookup it answered
 * gave, so every connection the package opens dials through the service, and a call without the service dials nothing.
 *
 * A refusal of the service is Studio's own answer, never the server's, so it reaches the caller as the very object on
 * every path. The service throws its refusal for a literal address it refuses, which the channel throws as raised
 * before any grpc-js object exists, and the lookup it answers hands its refusal of a resolved address to the channel's
 * resolver, which rejects a call that never got a transport with that refusal, the very object. Each such error is
 * recorded here, so the error table (`error-table.ts`) passes it on while every other value it does not know becomes
 * a fixed sentence. The one error of the answered lookup that is not recorded is the resolver's own: a name no
 * resolver answers is a server that could not be reached, told apart by `syscall === "getaddrinfo"`, the member Node
 * documents on a system error and sets on every `dns.lookup` failure (Bun sets it too), which grpc-js words as a
 * name resolution failure; a refusal of the service carries no `syscall`.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "./errors";

/** The lookup a socket takes: the service's own type, so this module imports no socket module. */
export type EgressLookup = ReturnType<SocketEgress["lookup"]>;

/** The lookup source the SDK's gRPC channel takes: asked once with the target's bare host. */
export type EgressLookupSource = (host: string) => EgressLookup;

/** The sentence of a call whose context carries no egress service. */
export const MILVUS_NO_EGRESS_SERVICE =
  "This call carries no socket egress service, so the Milvus provider dials nothing: Studio's host passes the service on every call.";

/** The service's refusals, each an Error; a refusal that is no Error is not kept, and the table words it as unknown. */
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
  if (service === undefined) throw new DatabaseConfigError(MILVUS_NO_EGRESS_SERVICE);
  return service;
}

/** The channel's lookup source over `service`: `egressLookup` for each host the channel asks for. */
export function egressLookupSource(service: SocketEgress): EgressLookupSource {
  return (host) => egressLookup(service, host);
}

/**
 * The lookup the channel that dials `host` takes, from `service`, every refusal of the service recorded.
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
