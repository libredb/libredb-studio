/**
 * A copy of the Qdrant package's tests/helpers/egress.ts at 177f9e83a, byte equal but for this paragraph.
 *
 * Stand-ins for the call's socket egress service (`ctx.socketEgress`), which Studio's host passes on every call: one
 * that admits every host and answers the runtime's own resolver, and one that refuses, by throwing for the literal it
 * is asked about or by handing the socket its refusal from the lookup it answers. Each records the hosts it was asked
 * about, so a test sees that every socket dialled through it.
 */
import { lookup as dnsLookup } from "node:dns";
import type { SocketEgress } from "@libredb/provider-sdk/calls";

export interface RecordingEgress extends SocketEgress {
  /** Every host the service was asked a lookup for, in order. */
  readonly asked: string[];
  /** Every hostname a socket resolved through an answered lookup, in order. */
  readonly resolved: string[];
}

/** A service that admits every host: its lookup is the runtime's resolver, each call recorded. */
export function passThroughEgress(): RecordingEgress {
  const asked: string[] = [];
  const resolved: string[] = [];
  return {
    asked,
    resolved,
    lookup(host) {
      asked.push(host);
      return ((hostname: string, options: unknown, callback: unknown) => {
        resolved.push(hostname);
        (dnsLookup as (...args: unknown[]) => void)(hostname, options, callback);
      }) as ReturnType<SocketEgress["lookup"]>;
    },
  };
}

/**
 * A service that admits every host and answers 127.0.0.1 for it, whatever the name, in both shapes node:net asks a
 * lookup for (one address, or every address with `all`): a request to a name no resolver knows reaches a local server
 * only through this lookup.
 */
export function loopbackEgress(): RecordingEgress {
  const asked: string[] = [];
  const resolved: string[] = [];
  return {
    asked,
    resolved,
    lookup(host) {
      asked.push(host);
      return ((hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
        resolved.push(hostname);
        if (options?.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
        else callback(null, "127.0.0.1", 4);
      }) as ReturnType<SocketEgress["lookup"]>;
    },
  };
}

/** A service that throws `refusal` for every host it is asked about, before any socket exists. */
export function throwingEgress(refusal: Error): RecordingEgress {
  const asked: string[] = [];
  return {
    asked,
    resolved: [],
    lookup(host) {
      asked.push(host);
      throw refusal;
    },
  };
}

/** A service whose answered lookup hands every socket `refusal`, as it does for a resolved address it refuses. */
export function handingEgress(refusal: Error): RecordingEgress {
  const asked: string[] = [];
  const resolved: string[] = [];
  return {
    asked,
    resolved,
    lookup(host) {
      asked.push(host);
      return ((hostname: string, _options: unknown, callback: (error: Error | null) => void) => {
        resolved.push(hostname);
        callback(refusal);
      }) as ReturnType<SocketEgress["lookup"]>;
    },
  };
}
