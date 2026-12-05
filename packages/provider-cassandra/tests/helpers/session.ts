/**
 * The session as the package's tests build it: from an open's context over a connection a test shapes, with the policy
 * of the profile the legacy suite named (`readOnly`, `sendsStatements`), and with the two transport seams the legacy
 * provider's constructor took. Nothing under src/ imports this file.
 */
import { type ConnectionFieldValues, envReader, type OpenContext, type OpenPolicy } from "@libredb/provider-sdk/calls";
import { readEndpoint } from "../../src/connection";
import { CassandraDriverTransport, type CassandraSession as DriverSession } from "../../src/driver-transport";
import { CassandraSession } from "../../src/session";
import type { CassandraTransport } from "../../src/transport";

/** The profile flags the legacy provider's execution context carried; absent is false. */
export interface ExecutionFlags {
  readonly readOnly?: boolean;
  readonly sendsStatements?: boolean;
}

/** The connection's fields, each one a test leaves `undefined` left out, as a connection that does not set it. */
function fieldsOf(connection: Readonly<Record<string, ConnectionFieldValues[string]>>): ConnectionFieldValues {
  return Object.fromEntries(Object.entries(connection).filter(([, value]) => value !== undefined));
}

/** The open's context over `connection`, under the policy of `execution`, with `overrides` beside it. */
export function openContext(
  connection: Readonly<Record<string, ConnectionFieldValues[string]>>,
  execution: ExecutionFlags = {},
  overrides: Partial<Omit<OpenContext, "connection" | "policy">> = {},
): OpenContext {
  const policy: OpenPolicy = {
    readOnly: execution.readOnly === true,
    sendsStatements: execution.sendsStatements === true,
    allowExternalFileAccess: false,
    refuseWrites: false,
    managed: false,
    literalSeedFile: false,
  };
  return {
    deadline: Date.now() + 60_000,
    signal: AbortSignal.timeout(60_000),
    env: envReader([], () => undefined),
    engine: "cassandra",
    connectionId: "cassandra-1",
    connection: fieldsOf(connection),
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
    ...overrides,
  };
}

/** A driver transport over `session`, dialling what `connection` names, with no TLS. */
export function driverTransport(
  connection: Readonly<Record<string, ConnectionFieldValues[string]>>,
  readTimeoutMs: number,
  session?: DriverSession,
): CassandraDriverTransport {
  return new CassandraDriverTransport(readEndpoint(fieldsOf(connection)), undefined, readTimeoutMs, session);
}

/** A session over `connection`, opened under the policy of `execution`, on the transports a test hands it. */
export function newSession(
  connection: Readonly<Record<string, ConnectionFieldValues[string]>>,
  execution: ExecutionFlags = {},
  transport?: CassandraTransport,
  openAgentTransport?: (readTimeoutMs: number) => CassandraTransport,
): CassandraSession {
  return new CassandraSession(openContext(connection, execution), transport, openAgentTransport);
}

/** Whether `session` is connected: the legacy provider's `isConnected()`, the session's own state. */
export function isConnected(session: CassandraSession): boolean {
  return (session as unknown as { connected: boolean }).connected;
}

/** The contract kind a package failure carries, which the record's `toThrown` hands Studio. */
export const errorKind = (error: unknown): unknown => (error as { kind?: unknown }).kind;
