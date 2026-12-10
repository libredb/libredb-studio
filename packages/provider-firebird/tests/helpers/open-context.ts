/**
 * The open's context as the package's session tests build it: an editor's policy, a connection
 * a test shapes, and a stand-in egress service whose every lookup is recorded and answered with the loopback address,
 * so a socket dials a local listener whatever name the connection gives it.
 */
import type { LookupFunction } from "node:net";
import { envReader, type OpenContext, type OpenPolicy } from "@libredb/provider-sdk/calls";

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** A stand-in egress service: every host it is asked for, in order, and a lookup that answers 127.0.0.1. */
export interface RecordingEgress {
  readonly asked: string[];
  lookup(host: string): LookupFunction;
}

export function recordingEgress(): RecordingEgress {
  const asked: string[] = [];
  return {
    asked,
    lookup(host: string): LookupFunction {
      asked.push(host);
      return ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
        if (options?.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
        else callback(null, "127.0.0.1", 4);
      }) as unknown as LookupFunction;
    },
  };
}

/** The open's context over `connection`, with `overrides` beside it; the egress service is a recording one. */
export function openContext(
  connection: OpenContext["connection"],
  overrides: Partial<Omit<OpenContext, "connection">> = {},
): OpenContext {
  return {
    deadline: Date.now() + 60_000,
    signal: AbortSignal.timeout(60_000),
    env: envReader([], () => undefined),
    socketEgress: recordingEgress(),
    engine: "firebird",
    connectionId: "firebird-unit",
    connection,
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: EDITOR,
    ...overrides,
  };
}
