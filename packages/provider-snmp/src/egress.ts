/**
 * Where the agent is: the one address a connection's socket is connected to, answered by the call's egress service.
 *
 * EVERY ADDRESS COMES FROM THE SERVICE, AND THIS PACKAGE WRITES NO ADDRESS CHECK OF ITS OWN. Studio's host hands every
 * call a socket egress service (`ctx.socketEgress`); its `lookup(host)` throws core's refusal for an address literal
 * the rule refuses, before anything resolves, and otherwise answers a lookup that resolves the name, checks every
 * answer against the rule and hands on the first. The package asks the service once for the host without the brackets
 * an IPv6 literal is written in, calls the answered lookup once in the single-answer form a socket calls it in
 * (`lookup(host, {}, callback)`, Node's documented form), and connects its socket to the literal it was handed.
 * Without a service nothing is addressed: the refusal is by name, before any socket exists.
 *
 * WHY THE LOOKUP IS NOT HANDED TO THE SOCKET. A UDP socket created with a `lookup` option calls it for its implicit
 * bind address as well as for its target: measured on Node 24.22.1 and Bun 1.4.4 with no Studio code, a dgram socket
 * asked its lookup for `0.0.0.0` first and then for the target, a literal included. Core's rule with the private block
 * on refuses `0.0.0.0`, so a socket handed the service's lookup could never bind there. The legacy provider resolved
 * first for a related reason (a refused lookup inside the socket left the request with no callback and no deadline),
 * and this package keeps that order: resolve once through the service, then connect a socket that has no lookup of its
 * own to the checked literal, so there is no second resolution that could answer a different address.
 *
 * A REFUSAL OF THE SERVICE IS PASSED ON AS THE VERY OBJECT. Studio answers it from its own record, by identity, so it
 * is never wrapped or reworded, whether `lookup(host)` throws it or the answered lookup hands it back. The one error
 * the answered lookup hands on that is not the service's is the resolver's own (`syscall === "getaddrinfo"`, which
 * `dns.lookup` sets on every failure and Bun sets too): a name no resolver answers is reported in the client's words.
 */
import { isIP, type LookupFunction } from "node:net";
import { DatabaseConfigError } from "./kinds";

/** The service's lookup source: `ctx.socketEgress.lookup`, asked for the lookup of one host. */
export type LookupSource = (host: string) => LookupFunction;

/** The refusal of a connection handed no egress service: no socket is opened without the address Studio's rule answers. */
export const SNMP_NO_EGRESS_SERVICE =
  "This connection was handed no egress service, so the agent is not addressed: Studio's host hands one on every call.";

/** An address the service answered, and the family that picks the socket. */
export interface ServiceAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/** Whether `error` is the resolver's own failure for a name, rather than a refusal of the egress service. */
export function isResolverError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && (error as NodeJS.ErrnoException).syscall === "getaddrinfo";
}

/**
 * The address the call's egress service answers for `host`, asked once, its brackets stripped.
 *
 * @throws {DatabaseConfigError} When no service was handed, before anything is asked.
 * @throws The service's own refusal, as the very object, whether `lookupOf` throws it or the lookup hands it back; and
 *   the resolver's own error for a name it cannot answer, as itself, for the caller to word (`isResolverError`).
 * @throws {Error} When the service answers something that is not an address literal of the family it names, which is
 *   a defect of the service rather than a fact about the agent, so it rises as one and is never guessed at.
 */
export async function serviceAddress(host: string, lookupOf: LookupSource | undefined): Promise<ServiceAddress> {
  if (lookupOf === undefined) throw new DatabaseConfigError(SNMP_NO_EGRESS_SERVICE);
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const lookup = lookupOf(bare);
  const answer = await new Promise<{ address: unknown; family: unknown }>((resolve, reject) => {
    lookup(bare, {}, (error, address, family) => {
      if (error) {
        reject(error);
        return;
      }
      resolve({ address, family });
    });
  });
  const { address, family } = answer;
  if (typeof address !== "string" || (family !== 4 && family !== 6) || isIP(address) !== family) {
    throw new Error(
      "The call's egress service answered a lookup with something that is not an IPv4 or IPv6 address literal of the family it named, which is a defect of the service: nothing was sent.",
    );
  }
  return { address, family };
}
