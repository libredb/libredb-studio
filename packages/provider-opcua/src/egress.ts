/**
 * The call's socket egress service, as the package's OPC UA transport asks it (transport.ts): every socket the library
 * opens, the GetEndpoints dial and the session's dial alike, resolves its host through the lookup the service answered
 * for that host exactly as the transport dials it, so a call without the service dials nothing. That host is the one
 * the package's endpoint reader read (security.ts, `readEndpointUrl`), which admits printable ASCII alone, so the service
 * is asked the name a resolver answers, never a percent-encoded spelling.
 *
 * A refusal of the service is Studio's own answer, never the server's, so it reaches the caller as the very object on
 * every path. The service throws its refusal for a literal address it refuses, before any socket exists, and the lookup
 * it answers hands its refusal of a resolved address to the socket, whose error the library wraps in a new Error of
 * its own ("The connection may have been rejected by server"). Each refusal is recorded here and on the dial that met
 * it, so the library bridge passes on the recorded object in place of the library's wrapper, and the session's refusal
 * wording (session.ts) passes on any recorded refusal unchanged. The one error of the answered lookup that is not
 * recorded is the resolver's own: a name no resolver answers is a server that could not be reached, told apart by
 * `syscall === "getaddrinfo"`, the member Node documents on a system error and sets on every `dns.lookup` failure (Bun
 * sets it too); a refusal of the service carries no `syscall`.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";

/** The lookup a socket takes: the service's own type, so this module imports no socket module. */
export type EgressLookup = ReturnType<SocketEgress["lookup"]>;

/** The sentence of an open whose context carries no egress service. */
export const OPCUA_NO_EGRESS_SERVICE =
  "This call carries no socket egress service, so the OPC UA provider dials nothing: Studio's host passes the service on every call.";

/** The service's refusals, each an Error; a refusal that is no Error is not kept, and the caller words it as unknown. */
const refusals = new WeakSet<Error>();

/** Whether `error` is a refusal of the call's egress service, which passes on as the very object. */
export function isEgressRefusal(error: unknown): error is Error {
  return error instanceof Error && refusals.has(error);
}

/** Whether a lookup's error is the resolver's own failure (`dns.lookup` sets `syscall: "getaddrinfo"`). */
function isResolverError(error: Error): boolean {
  return (error as { syscall?: unknown }).syscall === "getaddrinfo";
}

/**
 * The lookup the socket that dials `host` takes, from `service`, every refusal of the service recorded here and handed
 * to `onRefusal`, the dial's own record.
 *
 * @throws The service's own refusal of a literal address, as the very object.
 */
export function egressLookup(service: SocketEgress, host: string, onRefusal: (refusal: Error) => void): EgressLookup {
  const record = (error: unknown): void => {
    if (!(error instanceof Error)) return;
    refusals.add(error);
    onRefusal(error);
  };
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
