/**
 * Stand-ins for the call's socket egress service (`ctx.socketEgress`), which Studio's host passes on every call: one
 * that admits every host and answers the runtime's own resolver, and one that refuses by handing the socket its refusal
 * from the lookup it answers. Each records the hosts it was asked about, so a test sees that every socket dialled
 * through it. A copy of the InfluxDB package's helpers (packages/provider-influxdb/tests/helpers/egress.ts), the two
 * this package's tests use.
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
