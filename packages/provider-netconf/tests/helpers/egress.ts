/**
 * Stand-ins for the socket egress service Studio's host hands every call, for the package's tests.
 *
 * `PASS_THROUGH_EGRESS` answers the runtime's own lookup for every host, so a loopback SSH server is reached; a test
 * that holds the service's refusal builds one with `refusingEgress`. Studio's address rule is Studio's, held by its own
 * tests: these stand-ins decide nothing.
 */
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import type { SocketEgress } from "@libredb/provider-sdk/calls";

/** Every host dials through the runtime's own lookup. */
export const PASS_THROUGH_EGRESS: SocketEgress = Object.freeze({
  lookup: () => dnsLookup as unknown as LookupFunction,
});

/**
 * A service that refuses: `when: "literal"` throws `refusal` when it is asked, as the host's service does for an
 * address literal it refuses, and `when: "resolved"` answers a lookup that hands `refusal` to the socket, as it does
 * for a name that resolves to a refused address. `asked` records each host it was asked for.
 */
export function refusingEgress(
  refusal: Error,
  when: "literal" | "resolved",
): SocketEgress & { readonly asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    lookup(host) {
      asked.push(host);
      if (when === "literal") throw refusal;
      return ((_hostname: string, _options: unknown, callback: (error: Error | null) => void) =>
        queueMicrotask(() => callback(refusal))) as unknown as LookupFunction;
    },
  };
}

/** A service that records each host it was asked for and the lookups it answered, and answers the runtime's own. */
export function recordingEgress(): SocketEgress & { readonly asked: string[]; readonly looked: string[] } {
  const asked: string[] = [];
  const looked: string[] = [];
  return {
    asked,
    looked,
    lookup(host) {
      asked.push(host);
      return ((hostname: string, options: unknown, callback: (...args: unknown[]) => void) => {
        looked.push(hostname);
        (dnsLookup as unknown as (...args: unknown[]) => void)(hostname, options, callback);
      }) as unknown as LookupFunction;
    },
  };
}
