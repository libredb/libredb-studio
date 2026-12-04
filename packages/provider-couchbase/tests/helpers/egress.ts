/**
 * Stand-ins for the call's socket egress service (`ctx.socketEgress`), which Studio's host passes on every call, as the
 * lookup source the package's transport is built with: one that admits every host and answers 127.0.0.1 for it,
 * whatever the name, so a request to a name no resolver knows reaches a local scripted server, and refuses the hosts a
 * test lists by throwing that host's refusal when it is asked about it, before any socket exists; and one whose lookup
 * calls back with a refusal, as core's lookup does for a DNS answer its rule refuses. Each records the hosts it was
 * asked about, so a test sees that every socket dialled through it.
 */
import type { LookupFunction } from "node:net";
import type { LookupSource } from "@libredb/provider-sdk/net";

export interface RecordingEgress {
  /** The lookup source a transport is built with: the service's `lookup`, as a package passes `ctx.socketEgress`. */
  readonly source: LookupSource;
  /** Every host the source was asked a lookup for, in order. */
  readonly asked: string[];
  /** Every hostname a socket resolved through an answered lookup, in order. */
  readonly resolved: string[];
}

/**
 * A service that answers 127.0.0.1 for every host, in both shapes node:net asks a lookup for (one address, or every
 * address with `all`), and throws `refusals[host]` for a host listed there, as core's service throws for a literal
 * address its rule refuses.
 */
export function loopbackEgress(refusals: Readonly<Record<string, Error>> = {}): RecordingEgress {
  const asked: string[] = [];
  const resolved: string[] = [];
  const source: LookupSource = (host) => {
    asked.push(host);
    const refusal = refusals[host];
    if (refusal !== undefined) throw refusal;
    return ((hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
      resolved.push(hostname);
      if (options?.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
      else callback(null, "127.0.0.1", 4);
    }) as unknown as LookupFunction;
  };
  return { source, asked, resolved };
}

/** A service whose lookup calls back with `refusal` for every name, as core's does for an answer its rule refuses. */
export function lookupRefusingEgress(refusal: Error): RecordingEgress {
  const asked: string[] = [];
  const resolved: string[] = [];
  const source: LookupSource = (host) => {
    asked.push(host);
    return ((hostname: string, _options: unknown, callback: (...args: unknown[]) => void) => {
      resolved.push(hostname);
      callback(refusal);
    }) as unknown as LookupFunction;
  };
  return { source, asked, resolved };
}

/** A service whose lookup never calls back, so a socket dialled through it stays connecting until it is stopped. */
export function stallingEgress(): RecordingEgress {
  const asked: string[] = [];
  const resolved: string[] = [];
  const source: LookupSource = (host) => {
    asked.push(host);
    return ((hostname: string) => {
      resolved.push(hostname);
    }) as unknown as LookupFunction;
  };
  return { source, asked, resolved };
}
