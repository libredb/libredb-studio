/**
 * Stand-ins for the call's socket egress service (`ctx.socketEgress`), which Studio's host passes on every call: one
 * that admits every host, answering a lookup of its own per host asked, and one that throws its refusal for every host,
 * as the service does for a literal address it refuses. Each records the hosts it was asked about and the lookups it
 * answered, so a test sees which lane dialled through which lookup. The fake seams never open a socket, so no lookup
 * answered here is ever called.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";

type Lookup = ReturnType<SocketEgress["lookup"]>;

export interface RecordingEgress extends SocketEgress {
  /** Every host the service was asked a lookup for, in order. */
  readonly asked: string[];
  /** Every lookup the service answered, in the order asked. */
  readonly answered: Lookup[];
}

/** A service that admits every host: each answer is a new lookup that fails the test if a socket ever calls it. */
export function recordingEgress(): RecordingEgress {
  const asked: string[] = [];
  const answered: Lookup[] = [];
  return {
    asked,
    answered,
    lookup(host) {
      asked.push(host);
      const lookup = (() => {
        throw new Error(`the fake egress lookup for ${host} was called, but the fake seams open no socket`);
      }) as unknown as Lookup;
      answered.push(lookup);
      return lookup;
    },
  };
}

/** A service that throws `refusal` for every host it is asked about, before any socket exists. */
export function throwingEgress(refusal: Error): RecordingEgress {
  const asked: string[] = [];
  return {
    asked,
    answered: [],
    lookup(host) {
      asked.push(host);
      throw refusal;
    },
  };
}
